import { z } from 'zod'

import { actorId, auditActorOf } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { findPagePlacement, listPageTree } from '../db/pageTreeReads.ts'
import type { PagePlacementRow, PageTreeRow } from '../db/pageTreeReads.ts'
import { lockPageForUpdate, lockPageTree, updatePagePlacement } from '../db/pageTreeWrites.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import { findRecord } from '../db/recordReads.ts'
import type { RecordRow } from '../db/recordReads.ts'
import { updateRecordAtRevision } from '../db/recordWrites.ts'
import { externalRefsForRevision } from '../db/externalRefReads.ts'
import { insertRevision } from '../db/revisionWrites.ts'
import { listTagsOnRecords } from '../db/tagReads.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import { PAGE_KINDS, PAGE_RECORD_TYPE } from '../records/pageType.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { findTextProblem, isStorableId } from '../records/textRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { placePage } from './pagePlacement.ts'
import type { PlacementRefusal } from './pagePlacement.ts'
import type { RecordCaller } from './records.ts'
import { revisionProvenance } from './revisionHistory.ts'

/**
 * The handbook (VEL-533, plan §5.3, ADR-0012): a workspace's Pages as a tree,
 * and moving a Page within it. Knows nothing about HTTP. A Page's content
 * changes through the record service; a new Page is placed there too.
 *
 * Reading the tree shows the Pages the caller may see. A viewer sees no
 * draft (ADR-0011). A Page whose parent is not shown sits at the top: its
 * parent is a draft the caller cannot see, or is archived and archived Pages
 * were not asked for. `detached` says the second, and only when the caller
 * can see that parent, so a viewer never learns a hidden draft is there.
 *
 * A move names the Page's revision, like any record change, and makes a new
 * one. It commits with its audit entry, `page.moved`, which carries ids only.
 * Moving an archived Page, or under an archived Page, is refused, with one
 * exception: the children of an archived Page may be reordered among
 * themselves. A move that would put a Page under itself is refused too.
 *
 * A move keeps a revision of the Page, like any record change (ADR-0013), and
 * takes the same `summary` and `sources`. A move from MCP must carry both.
 */

export type HandbookRefusal =
  /** No such workspace or Page, or one the caller cannot reach. */
  | 'not_found'
  /** The caller is a viewer in the workspace. */
  | 'forbidden'
  /** The input has the wrong shape, or `beforeId` is not a Page under the new parent. `issues` says where. */
  | 'invalid_input'
  /** The parent is not a Page in this workspace, or the caller cannot reach it. */
  | 'invalid_parent'
  /** The parent is the Page, or sits under it. */
  | 'page_cycle'
  /** The Page, or the parent, is archived. */
  | 'archived'
  /** A move from a surface that needs a summary and sources (MCP) left one out. */
  | 'provenance_required'

type Refused = { readonly kind: 'refused'; readonly refusal: HandbookRefusal; readonly issues: readonly RecordIssue[] }

export type HandbookOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

/** A move based on an old revision changes nothing and gives back the Page as it is now. */
export type HandbookMoveOutcome = HandbookOutcome<HandbookPage> | { readonly kind: 'stale'; readonly current: HandbookPage }

export type PageKind = (typeof PAGE_KINDS)[number]

/** One Page as the handbook shows it. */
export interface HandbookPage {
  readonly id: string
  readonly title: string
  readonly slug: string
  readonly status: string
  readonly kind: PageKind | null
  /** The parent the caller sees, or null at the top. */
  readonly parentId: string | null
  /** True when the Page has a parent the caller can see but the tree leaves out: an archived one. */
  readonly detached: boolean
  readonly archived: boolean
  readonly revision: number
  readonly tags: readonly { readonly id: string; readonly name: string; readonly archived: boolean }[]
}

export interface HandbookTree {
  /**
   * Without a tag: every Page shown, depth first, each Page's children after
   * it in their order. The top comes first, then detached Pages. With a tag:
   * the Pages carrying it, by title.
   */
  readonly pages: readonly HandbookPage[]
  /** True when the workspace has more Pages than HANDBOOK_PAGES_MAX. */
  readonly truncated: boolean
}

export interface ReadTreeInput {
  /** Only Pages with this tag, as a flat list. A tag the workspace does not have matches nothing. */
  readonly tag?: string
  /** Archived Pages too, in their places. */
  readonly includeArchived?: boolean
}

export interface MovePageInput extends Provenance {
  readonly expectedRevision: number
  /** The Page to sit under. Null: the top of the handbook. */
  readonly parentId: string | null
  /** Just before this Page under the new parent. Null or left out: last. */
  readonly beforeId?: string | null
}

/**
 * The most Pages one tree holds, archived ones counted. Lumen's handbook fits
 * many times over. Past this, the answer says it is cut short, and a Page
 * whose parent was cut sits at the top.
 */
export const HANDBOOK_PAGES_MAX = 2_000

export interface HandbookServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly logger: Logger
  readonly now: () => Date
}

export interface HandbookService {
  readonly readTree: (caller: RecordCaller, workspaceSlug: string, input: ReadTreeInput) => Promise<HandbookOutcome<HandbookTree>>
  readonly move: (caller: RecordCaller, workspaceSlug: string, pageId: string, input: MovePageInput) => Promise<HandbookMoveOutcome>
}

const idSchema = z.string().min(1).max(200)
const readInputSchema = z.object({ tag: idSchema.optional(), includeArchived: z.boolean().optional() }).strict()
const moveInputSchema = z
  .object({ expectedRevision: z.number().int().min(1), parentId: idSchema.nullable(), beforeId: idSchema.nullable().optional(), ...provenanceShape })
  .strict()
const kindSchema = z.enum(PAGE_KINDS).nullable()
const storedFieldsSchema = z.record(z.string(), z.unknown())

function refused(refusal: HandbookRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): HandbookOutcome<Output> {
  const problem = findTextProblem(input)

  if (problem !== null) {
    return refused('invalid_input', [problem])
  }

  const parsed = schema.safeParse(input)

  return parsed.success ? ok(parsed.data) : refused('invalid_input', toRecordIssues(parsed.error, null))
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
}

/** The workspace, if the caller can reach it, or why not. Moves need editor or owner. */
async function reach(dependencies: HandbookServiceDependencies, caller: RecordCaller, workspaceSlug: string, access: 'read' | 'write'): Promise<HandbookOutcome<Reached>> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  return ok({ scope, workspace })
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createHandbookService(dependencies: HandbookServiceDependencies): HandbookService {
  return {
    readTree: (caller, workspaceSlug, input) => readTree(dependencies, caller, workspaceSlug, input),
    move: (caller, workspaceSlug, pageId, input) => movePage(dependencies, caller, workspaceSlug, pageId, input),
  }
}

type TagsByPage = ReadonlyMap<string, HandbookPage['tags']>

async function tagsOnPages(db: DatabaseExecutor, scope: WorkspaceScope, pageIds: readonly string[]): Promise<TagsByPage> {
  const byPage = new Map<string, { id: string; name: string; archived: boolean }[]>()

  for (const row of await listTagsOnRecords(db, scope, pageIds)) {
    byPage.set(row.recordId, [...(byPage.get(row.recordId) ?? []), { id: row.id, name: row.name, archived: row.archivedAt !== null }])
  }

  return byPage
}

/** A tree row as the handbook shows it, with the parent the caller sees. Pure. */
function toPage(row: PageTreeRow, placement: { readonly parentId: string | null; readonly detached: boolean }, tags: TagsByPage): HandbookPage {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    status: row.status,
    // The type's schema allows only these, so anything else is a stored record that breaks its type.
    kind: kindSchema.parse(row.kind),
    parentId: placement.parentId,
    detached: placement.detached,
    archived: row.archivedAt !== null,
    revision: row.revision,
    tags: tags.get(row.id) ?? [],
  }
}

/**
 * The Pages in tree order: the top first, then detached Pages, each followed
 * by its children, depth first. `pages` are in sibling order. Pure.
 */
function inTreeOrder(pages: readonly HandbookPage[]): readonly HandbookPage[] {
  const children = new Map<string | null, HandbookPage[]>()

  for (const page of pages) {
    children.set(page.parentId, [...(children.get(page.parentId) ?? []), page])
  }

  const top = children.get(null) ?? []
  const ordered: HandbookPage[] = []
  const visit = (page: HandbookPage) => {
    ordered.push(page)
    for (const child of children.get(page.id) ?? []) {
      visit(child)
    }
  }

  for (const page of [...top.filter((candidate) => !candidate.detached), ...top.filter((candidate) => candidate.detached)]) {
    visit(page)
  }

  return ordered
}

const titleOrder = new Intl.Collator('en', { sensitivity: 'base' })

/** The tree the caller sees from every Page they may see. `shownIds`: the Pages the tree shows. Pure. */
function placementsFor(rows: readonly PageTreeRow[], shownIds: ReadonlySet<string>): ReadonlyMap<string, { readonly parentId: string | null; readonly detached: boolean }> {
  const visibleIds = new Set(rows.map((row) => row.id))

  return new Map(
    rows.map((row) => {
      const parentShown = row.parentId !== null && shownIds.has(row.parentId)

      return [row.id, { parentId: parentShown ? row.parentId : null, detached: !parentShown && row.parentId !== null && visibleIds.has(row.parentId) }]
    }),
  )
}

async function readTree(dependencies: HandbookServiceDependencies, caller: RecordCaller, workspaceSlug: string, input: ReadTreeInput): Promise<HandbookOutcome<HandbookTree>> {
  const parsed = parseInput(readInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace } = reached.value
  const tagId = parsed.value.tag ?? null

  // One snapshot, so the Pages, their tags and the tagged ones agree.
  return dependencies.db.transaction(
    async (tx): Promise<HandbookOutcome<HandbookTree>> => {
      // One more than shown says whether the tree was cut short.
      const all = await listPageTree(tx, scope, workspace.id, { tagId: null, limit: HANDBOOK_PAGES_MAX + 1 })
      const rows = all.slice(0, HANDBOOK_PAGES_MAX)
      const inTree = rows.filter((row) => parsed.value.includeArchived === true || row.archivedAt === null)
      const placements = placementsFor(rows, new Set(inTree.map((row) => row.id)))
      const tagged = tagId === null ? null : new Set((await listPageTree(tx, scope, workspace.id, { tagId, limit: HANDBOOK_PAGES_MAX + 1 })).map((row) => row.id))
      const shown = tagged === null ? inTree : inTree.filter((row) => tagged.has(row.id))
      const tags = await tagsOnPages(tx, scope, shown.map((row) => row.id))
      const pages = shown.map((row) => toPage(row, placements.get(row.id) ?? { parentId: null, detached: false }, tags))

      return ok({
        pages: tagged === null ? inTreeOrder(pages) : [...pages].sort((a, b) => titleOrder.compare(a.title, b.title) || (a.id < b.id ? -1 : 1)),
        truncated: all.length > HANDBOOK_PAGES_MAX,
      })
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

/**
 * The parent a Page shows, as the tree shows it by default: a current parent
 * the caller sees, or none. An archived parent the caller sees makes the Page
 * detached.
 */
async function seenPlacement(db: DatabaseExecutor, scope: WorkspaceScope, row: RecordRow, parentId: string | null): Promise<{ readonly parentId: string | null; readonly detached: boolean }> {
  const parent = parentId === null ? null : await findRecord(db, scope, row.workspaceId, parentId)

  if (parent === null) {
    return { parentId: null, detached: false }
  }

  return parent.archivedAt === null ? { parentId: parent.id, detached: false } : { parentId: null, detached: true }
}

/** One Page as the default tree shows it, for a move's answer and a stale one, so both agree with the tree. */
async function pageOf(db: DatabaseExecutor, scope: WorkspaceScope, row: RecordRow, placement: PagePlacementRow): Promise<HandbookPage> {
  const fields = storedFieldsSchema.parse(row.fields)
  const kind = Object.hasOwn(fields, 'kind') ? fields.kind : undefined
  const treeRow: PageTreeRow = { ...row, kind: typeof kind === 'string' ? kind : null, parentId: placement.parentId, sortKey: placement.sortKey }

  return toPage(treeRow, await seenPlacement(db, scope, row, placement.parentId), await tagsOnPages(db, scope, [row.id]))
}

/** The Page a move is about, as it is now, or why the move may not go ahead. */
interface MoveTarget {
  readonly reached: Reached
  readonly row: RecordRow
  readonly placement: PagePlacementRow
}

async function reachForMove(
  dependencies: HandbookServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  pageId: string,
  expectedRevision: number,
): Promise<HandbookMoveOutcome | { readonly kind: 'target'; readonly target: MoveTarget }> {
  if (!isStorableId(pageId)) {
    return refused('not_found')
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace } = reached.value
  const row = await findRecord(dependencies.db, scope, workspace.id, pageId)
  const placement = row?.type === PAGE_RECORD_TYPE ? await findPagePlacement(dependencies.db, scope, workspace.id, pageId) : null

  if (row === null || placement === null) {
    return refused('not_found')
  }

  if (row.archivedAt !== null) {
    return refused('archived')
  }

  if (row.revision !== expectedRevision) {
    return { kind: 'stale', current: await pageOf(dependencies.db, scope, row, placement) }
  }

  return { kind: 'target', target: { reached: reached.value, row, placement } }
}

/** What a move refuses for each placement problem. */
const MOVE_PLACEMENT_REFUSALS: Readonly<Record<PlacementRefusal, HandbookRefusal>> = {
  invalid_parent: 'invalid_parent',
  archived_parent: 'archived',
  page_cycle: 'page_cycle',
  not_a_sibling: 'invalid_input',
}

type Committed = { readonly kind: 'written'; readonly value: HandbookPage } | { readonly kind: 'refused'; readonly refusal: HandbookRefusal }

/**
 * Checks, inside the move's transaction, that the caller may still write in
 * the workspace. The membership row is locked for share until commit, so a
 * removal or demotion waits for the move.
 */
async function writeAccessRefusal(tx: DatabaseExecutor, caller: RecordCaller, workspaceId: string): Promise<HandbookRefusal | null> {
  const role = await lockActorForShare(tx, workspaceId, caller.actor)

  if (role === null) {
    return 'not_found'
  }

  return canWrite(role) ? null : 'forbidden'
}

async function movePage(
  dependencies: HandbookServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  pageId: string,
  input: MovePageInput,
): Promise<HandbookMoveOutcome> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = missingProvenanceIssues(caller.surface, input)

  if (unexplained.length > 0) {
    return refused('provenance_required', unexplained)
  }

  const parsed = parseInput(moveInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const found = await reachForMove(dependencies, caller, workspaceSlug, pageId, parsed.value.expectedRevision)

  if (found.kind !== 'target') {
    return found
  }

  const { target } = found
  const move = { parentId: parsed.value.parentId, beforeId: parsed.value.beforeId ?? null, provenance: parsed.value }
  let written: Committed

  try {
    written = await withSiblingKeyClashExplained(target.row.id, () => dependencies.db.transaction((tx) => applyMove(dependencies, caller, tx, target, move)))
  } catch (error: unknown) {
    // The Page moved on before the move took its lock. The transaction rolled back, so nothing was written.
    if (!(error instanceof LostMoveError)) {
      throw error
    }

    return afterLostMove(dependencies, target)
  }

  if (written.kind === 'refused') {
    return refused(written.refusal, written.refusal === 'invalid_input' ? [{ path: 'beforeId', message: 'Choose a page directly under the new parent' }] : [])
  }

  dependencies.logger.info('handbook: moved', { workspaceId: target.row.workspaceId, recordId: target.row.id, revision: written.value.revision, by: actorId(caller.actor) })
  return ok(written.value)
}

/**
 * Thrown inside a move's transaction when the Page is no longer at the
 * revision the move was based on, is archived, or is gone. Throwing rolls the
 * transaction back, so a renumber already written goes too. `movePage` catches
 * it and answers for the Page as it is now.
 */
class LostMoveError extends Error {
  override readonly name = 'LostMoveError'
}

/** Thrown when two siblings would share a sort key. Under the tree lock that cannot happen, so it is a bug in the placement. */
export class SiblingSortKeyClashError extends Error {
  override readonly name = 'SiblingSortKeyClashError'
}

/** Runs a move, naming a sibling key clash plainly rather than passing on the database's error. Anything else is thrown as it is. */
async function withSiblingKeyClashExplained<Value>(pageId: string, work: () => Promise<Value>): Promise<Value> {
  try {
    return await work()
  } catch (error: unknown) {
    if (findPostgresError(error)?.constraint_name !== 'page_tree_sibling_sort_key_unique') {
      throw error
    }

    throw new SiblingSortKeyClashError(`Moving page ${pageId} gave two siblings the same sort key`, { cause: error })
  }
}

/** The move's one transaction: checks, the new place and revision, and the audit entry. A null value: the Page moved on first. */
async function applyMove(
  dependencies: HandbookServiceDependencies,
  caller: RecordCaller,
  tx: DatabaseExecutor,
  target: MoveTarget,
  move: { readonly parentId: string | null; readonly beforeId: string | null; readonly provenance: Provenance },
): Promise<Committed> {
  const { scope, workspace } = target.reached
  const denied = await writeAccessRefusal(tx, caller, workspace.id)

  if (denied !== null) {
    return { kind: 'refused', refusal: denied }
  }

  // The Page is checked and its place read under the tree lock, before anything is written, so the
  // placement below works from where the Page sits now, not where it sat when the move was asked for.
  await lockPageTree(tx, workspace.id)
  const locked = await lockPageForUpdate(tx, scope, workspace.id, target.row.id)
  const current = locked === null ? null : await findPagePlacement(tx, scope, workspace.id, target.row.id)

  if (locked === null || current === null || locked.revision !== target.row.revision || locked.archivedAt !== null) {
    throw new LostMoveError(`Page ${target.row.id} moved on before its move`)
  }

  const placed = await placePage(tx, scope, { workspaceId: workspace.id, pageId: target.row.id, currentParentId: current.parentId, parentId: move.parentId, beforeId: move.beforeId })

  if (placed.kind === 'refused') {
    return { kind: 'refused', refusal: MOVE_PLACEMENT_REFUSALS[placed.refusal] }
  }

  const revisionTarget = { workspaceId: workspace.id, recordId: target.row.id, revision: target.row.revision, state: 'active' as const }
  const updated = await updateRecordAtRevision(tx, scope, revisionTarget, { updatedAt: dependencies.now() })

  // The row is locked at this revision, so this means a bug; rolling back keeps the tree as it was.
  if (updated === null) {
    throw new LostMoveError(`Page ${target.row.id} changed while locked`)
  }

  const placement = { workspaceId: workspace.id, pageId: updated.id, parentId: move.parentId, sortKey: placed.sortKey }

  if (!(await updatePagePlacement(tx, scope, placement))) {
    throw new Error(`Page ${updated.id} has no place in the handbook tree`)
  }

  const tags = await tagsOnPages(tx, scope, [updated.id])

  await insertRevision(
    tx,
    updated,
    { tags: tags.get(updated.id) ?? [], externalRefs: await externalRefsForRevision(tx, updated.id) },
    revisionProvenance(caller, move.provenance),
  )
  await recordAuditEntry(drizzleAuditWriter(tx), {
    action: 'page.moved',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: workspace.id,
    targetId: updated.id,
    details: { revision: updated.revision, fromParentId: current.parentId, toParentId: move.parentId },
  })

  return { kind: 'written', value: await pageOf(tx, scope, updated, { parentId: move.parentId, sortKey: placed.sortKey }) }
}

/** The answer when the Page changed between the checks and the move: archived, gone, or stale with the Page as it is now. */
async function afterLostMove(dependencies: HandbookServiceDependencies, target: MoveTarget): Promise<HandbookMoveOutcome> {
  const { scope, workspace } = target.reached
  const row = await findRecord(dependencies.db, scope, workspace.id, target.row.id)
  const placement = row === null ? null : await findPagePlacement(dependencies.db, scope, workspace.id, row.id)

  if (row === null || placement === null) {
    return refused('not_found')
  }

  return row.archivedAt === null ? { kind: 'stale', current: await pageOf(dependencies.db, scope, row, placement) } : refused('archived')
}
