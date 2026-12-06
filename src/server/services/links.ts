import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { accountIdOf, actorId, auditActorOf } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { insertLinkChange } from '../db/linkChangeWrites.ts'
import { classifyLinkConstraint } from '../db/linkConstraints.ts'
import { findOwnerEnd, listLinkTargetsFromOfKind, listLinkEnds, listOwnedEnds } from '../db/linkReads.ts'
import type { LinkDirection, LinkEndRow, LinkFarEnd, LinkRow } from '../db/linkReads.ts'
import { deleteLinkFromSource, insertLink, lockLinkEndForShare, lockLinkSourceForNoKeyUpdate, lockLinkTargetForShare } from '../db/linkWrites.ts'
import { findRecord, findRecordInScope, listRecordSummaries } from '../db/recordReads.ts'
import type { RecordRow, RecordSummaryRow } from '../db/recordReads.ts'
import { RECORD_LINK_NOTE_MAX_CHARACTERS } from '../db/schema/index.ts'
import { listDirectoryPersonNamesById } from '../db/personReads.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { editorOnlyStatusesOf, OWNED_BY_LINK_KIND, PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordLinkDefinition, RecordTypeRegistry } from '../records/recordTypes.ts'
import { findTextProblem, isStorableId, visibleText } from '../records/textRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { linkChangeRow } from './linkChangeRows.ts'
import { decodeLinkChangeCursor, LINK_CHANGE_CURSOR_MAX_CHARACTERS, LINK_CHANGE_PAGE_LIMIT_DEFAULT, LINK_CHANGE_PAGE_LIMIT_MAX, readLinkChangePage } from './linkHistory.ts'
import type { LinkChangePage, ListLinkChangesInput } from './linkHistory.ts'
import type { RecordCaller } from './records.ts'
import { runCancellable, throwIfCancelled } from './writeCancellation.ts'
import type { WriteOptions } from './writeCancellation.ts'
import { writeRoute } from './writeRoute.ts'

/**
 * Links between records (VEL-528, plan §5.4, ADR-0008). Knows nothing about
 * HTTP: the REST routes and, later, the MCP tools call it.
 *
 * A link goes from a source record to a target record, with a kind the
 * source's type declares for the target's type. Both ends show it, each with
 * its own label. Links may cross workspaces: making one needs edit rights on
 * the source's workspace and view rights on the target's. A target the caller
 * cannot reach is `not_found`, exactly like one that does not exist.
 *
 * Reading the links of a record the caller can see shows every link that
 * touches it. A far end in a workspace the caller cannot reach is a
 * restricted record in that workspace: no id, type, title, status, archive
 * state or fields. The one addition: a restricted end that is a current
 * Person also carries the Person's name, which every member may see
 * (decision 22). A link's note belongs to its source, so it is hidden when
 * the source is restricted.
 *
 * Owners stay in `record.owner_id` and show as derived `owned_by` links: on
 * the record, its owner, and on a Person, what they own. A derived link has no
 * id and cannot be removed here. The owner changes with the record.
 *
 * Adding or removing a link changes neither record's revision, and links are
 * not part of a revision (ADR-0013): the audit log records each one. Archiving a
 * record keeps its links, which then show the far end as archived to anyone
 * who can see it. An archived record can gain no link, and loses none, until
 * it is restored. The one exception: removing a link whose target is in a
 * workspace the caller cannot reach goes ahead, since refusing would tell
 * them the target is archived.
 *
 * Every write commits with its audit entry, and with a row in
 * `record_link_change` saying who made the change, where from, why and from
 * what (ADR-0018). A write may carry a summary and sources; one from MCP must
 * carry both, or it is refused as `provenance_required`, as for records. A
 * write may also take an abort signal: one aborted before the commit rolls
 * the write back as `cancelled`. The log stream carries ids and the kind only.
 */

export type LinkRefusal =
  /** No such workspace, record or link, or one the caller cannot reach. */
  | 'not_found'
  /** The caller is a viewer in the source record's workspace. */
  | 'forbidden'
  /** The input has the wrong shape. `issues` says where. */
  | 'invalid_input'
  /** The source's type declares no link of this kind to the target's type. */
  | 'unknown_link_kind'
  /** The same link, with the same kind, already joins the two records. */
  | 'link_exists'
  /** The source's type allows one link of this kind to the target's type, and the source already makes one (VEL-608). Remove it first. */
  | 'link_limit_reached'
  /** A record cannot link to itself. */
  | 'self_link'
  /** One end is archived. Restore it first. On a removal, only a target the caller can see is checked. */
  | 'archived'
  /** A write from a surface that needs a summary and sources (MCP) left one out (decision 63). */
  | 'provenance_required'
  /** The write's signal aborted before it committed. Nothing was written. */
  | 'cancelled'

type Refused = { readonly kind: 'refused'; readonly refusal: LinkRefusal; readonly issues: readonly RecordIssue[] }

export type LinkOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

export interface LinkWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
}

/** The record at the other end of a link, as much of it as the caller may see. */
export type LinkEndView =
  | {
      readonly restricted: false
      readonly id: string
      readonly workspace: LinkWorkspace
      readonly type: string
      readonly title: string
      readonly status: string
      readonly archived: boolean
    }
  /**
   * A record in a workspace the caller cannot reach: which workspace it is in.
   * For a current Person, also their name, which every member may see
   * (decision 22). Null for any other record, and for an archived Person.
   */
  | { readonly restricted: true; readonly workspace: LinkWorkspace; readonly personName: string | null }

export interface LinkView {
  /** Null for a derived owner link, which is not stored as a link, and for a link whose source the caller cannot see. */
  readonly id: string | null
  /** True for an owner link, derived from `record.owner_id`. It cannot be removed through links. */
  readonly derived: boolean
  readonly kind: string
  /** The label for this end: the source's label on an outgoing link, the target's on an incoming one. */
  readonly label: string
  readonly direction: LinkDirection
  /** Null when there is none, or when the source is a record the caller cannot see. */
  readonly note: string | null
  readonly far: LinkEndView
}

export interface RecordLinks {
  /** From this record: its owner first, then its links, oldest first. */
  readonly outgoing: readonly LinkView[]
  /** To this record: for a Person, what they own first, then links, oldest first. */
  readonly incoming: readonly LinkView[]
  /** True when a list was cut short at LINKS_LIST_MAX. */
  readonly truncated: boolean
}

export interface CreateLinkInput extends Provenance {
  readonly targetId: string
  readonly kind: string
  /** Up to RECORD_LINK_NOTE_MAX_CHARACTERS after trimming. Blank or null for none. */
  readonly note?: string | null
}

/** What a removal may say about itself. Needed from MCP. */
export type RemoveLinkInput = Provenance

/** The most links, or owned records, one list holds. Past this, the answer says it is cut short. */
export const LINKS_LIST_MAX = 500

/** How an owner link reads at each end. Owners are not declared in the registry (`OWNED_BY_LINK_KIND`). */
export const OWNED_BY_LABEL = 'Owner'
export const OWNS_LABEL = 'Owns'

export interface LinkServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly logger: Logger
  readonly now: () => Date
}

export interface LinkService {
  /** Every link touching a record the caller can see, both ways, with owner links. */
  readonly listForRecord: (caller: RecordCaller, workspaceSlug: string, recordId: string) => Promise<LinkOutcome<RecordLinks>>
  /** Links the source record to a target in any workspace the caller reaches. */
  readonly create: (caller: RecordCaller, workspaceSlug: string, sourceId: string, input: CreateLinkInput, options?: WriteOptions) => Promise<LinkOutcome<LinkView>>
  /** Removes a link the source record makes. */
  readonly remove: (
    caller: RecordCaller,
    workspaceSlug: string,
    sourceId: string,
    linkId: string,
    input?: RemoveLinkInput,
    options?: WriteOptions,
  ) => Promise<LinkOutcome<null>>
  /** The links made and removed from or to a record the caller can see, newest first (VEL-581). */
  readonly listChanges: (caller: RecordCaller, workspaceSlug: string, recordId: string, input?: ListLinkChangesInput) => Promise<LinkOutcome<LinkChangePage>>
}

/** Thrown when a stored link no longer matches the registry: its kind is not declared for its ends' types. A bug or a missing data migration. */
export class StoredLinkMismatchError extends Error {
  override readonly name = 'StoredLinkMismatchError'
}

const idSchema = z.string().min(1).max(200)

const createInputSchema = z
  .object({
    targetId: idSchema,
    kind: z.string().min(1).max(100),
    note: visibleText(z.string().trim().max(RECORD_LINK_NOTE_MAX_CHARACTERS)).nullable().optional(),
    ...provenanceShape,
  })
  .strict()

const removeInputSchema = z.object(provenanceShape).strict()

function refused(refusal: LinkRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** Parses an input at the service boundary, refusing text Postgres would refuse first. */
function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): LinkOutcome<Output> {
  const problem = findTextProblem(input)

  if (problem !== null) {
    return refused('invalid_input', [problem])
  }

  const parsed = schema.safeParse(input)

  return parsed.success ? ok(parsed.data) : refused('invalid_input', toRecordIssues(parsed.error, null))
}

/** Refuses a write from a surface that needs a summary and sources, such as MCP, when it left either out (decision 63). Null when it may go ahead. Pure. */
function provenanceRefusal(caller: RecordCaller, provenance: Provenance): Refused | null {
  const issues = missingProvenanceIssues(caller.surface, provenance)

  return issues.length === 0 ? null : refused('provenance_required', issues)
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
  readonly record: RecordRow
}

/** The record, if the caller can reach it, or why not. Writes need editor or owner in its workspace. */
async function reachRecord(
  db: DatabaseExecutor,
  registry: RecordTypeRegistry,
  caller: RecordCaller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  access: 'read' | 'write',
): Promise<LinkOutcome<Reached>> {
  const { workspaceSlug, recordId } = target

  if (!isStorableId(recordId)) {
    return refused('not_found')
  }

  const scope = await loadWorkspaceScope(db, caller.actor, editorOnlyStatusesOf(registry))
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  const record = await findRecord(db, scope, workspace.id, recordId)

  return record === null ? refused('not_found') : ok({ scope, workspace, record })
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createLinkService(dependencies: LinkServiceDependencies): LinkService {
  return {
    listForRecord: (caller, workspaceSlug, recordId) => listForRecord(dependencies, caller, workspaceSlug, recordId),
    create: (caller, workspaceSlug, sourceId, input, options = {}) => createLink(dependencies, caller, workspaceSlug, sourceId, input, options),
    remove: (caller, workspaceSlug, sourceId, linkId, input = {}, options = {}) =>
      removeLink(dependencies, caller, { workspaceSlug, sourceId, linkId }, input, options),
    listChanges: (caller, workspaceSlug, recordId, input = {}) => listChanges(dependencies, caller, workspaceSlug, recordId, input),
  }
}

/** The declared link of `kind` from `sourceType` to `targetType`, or null. */
function declaredLink(registry: RecordTypeRegistry, sourceType: string, kind: string, targetType: string): RecordLinkDefinition | null {
  return registry.find(sourceType)?.links.find((link) => link.kind === kind && link.targetType === targetType) ?? null
}

/** What the caller may see of the far ends: full summaries from a scoped read, and Person names from the directory-names exception. */
interface VisibleEnds {
  readonly summaries: ReadonlyMap<string, RecordSummaryRow>
  readonly personNames: ReadonlyMap<string, string>
}

/** A far end's view: visible when a scoped read gave back its summary, restricted otherwise. Pure. */
function farEndView(far: LinkFarEnd, visible: VisibleEnds): LinkEndView {
  const workspace = { id: far.workspaceId, slug: far.workspaceSlug, name: far.workspaceName }
  const summary = visible.summaries.get(far.id)

  if (summary === undefined) {
    return { restricted: true, workspace, personName: visible.personNames.get(far.id) ?? null }
  }

  return { restricted: false, id: summary.id, workspace, type: summary.type, title: summary.title, status: summary.status, archived: summary.archivedAt !== null }
}

/** What reading a record's links found, before it is shown. */
interface LinkEnds {
  readonly outgoing: readonly LinkEndRow[]
  readonly incoming: readonly LinkEndRow[]
  readonly owner: LinkFarEnd | null
  readonly owned: readonly LinkFarEnd[]
}

/**
 * The ends with every far end left out that sits in a workspace the caller
 * reaches but that the scoped read did not return. Only a record kept from
 * the caller in their own workspace, such as a draft page a viewer cannot
 * see (ADR-0011), can be one. Shown as restricted, it would tell them such a
 * record exists, its type from the label, and how many there are. A far end
 * in a workspace the caller cannot reach keeps the restricted shape
 * (ADR-0008). The reads already leave these out in SQL, so a list's limit
 * counts only ends that are shown (`farEndNotHiddenInScope`); this keeps the
 * rule if a read ever stops doing so. Pure.
 */
function withoutHiddenInScope(scope: WorkspaceScope, ends: LinkEnds, summaries: ReadonlyMap<string, RecordSummaryRow>): LinkEnds {
  const shown = (far: LinkFarEnd) => summaries.has(far.id) || !scope.workspaces.some((candidate) => candidate.id === far.workspaceId)

  return {
    outgoing: ends.outgoing.filter((row) => shown(row.far)),
    incoming: ends.incoming.filter((row) => shown(row.far)),
    owner: ends.owner === null || shown(ends.owner) ? ends.owner : null,
    owned: ends.owned.filter(shown),
  }
}

/** The label for one end of a stored link. Throws for a link the registry no longer declares. */
function labelFor(registry: RecordTypeRegistry, seen: RecordRow, row: LinkEndRow, direction: LinkDirection): string {
  const [sourceType, targetType] = direction === 'outgoing' ? [seen.type, row.far.type] : [row.far.type, seen.type]
  const declared = declaredLink(registry, sourceType, row.link.kind, targetType)

  if (declared === null) {
    throw new StoredLinkMismatchError(`Stored link ${row.link.id} has kind "${row.link.kind}", which ${sourceType} does not declare for ${targetType}`)
  }

  return direction === 'outgoing' ? declared.label : declared.inverseLabel
}

/** The links as the caller may see them. Pure. */
function toRecordLinks(
  registry: RecordTypeRegistry,
  scope: WorkspaceScope,
  seen: RecordRow,
  ends: LinkEnds,
  visible: VisibleEnds,
): RecordLinks {
  const inScope = (workspaceId: string) => scope.workspaces.some((candidate) => candidate.id === workspaceId)
  // An outgoing link's source is the record being read. An incoming link's source is the far end, which
  // may be out of reach even in a workspace the caller reaches, such as a draft page a viewer cannot see.
  const sourceVisible = (row: LinkEndRow, direction: LinkDirection) =>
    inScope(row.link.workspaceId) && (direction === 'outgoing' || visible.summaries.has(row.far.id))
  const stored = (direction: LinkDirection) => (row: LinkEndRow): LinkView => ({
    // The id is for acting on the link, which only an editor of its source can do. A source out of
    // reach gives the caller nothing to act on, and the id would name a link they cannot read.
    id: sourceVisible(row, direction) ? row.link.id : null,
    derived: false,
    kind: row.link.kind,
    label: labelFor(registry, seen, row, direction),
    direction,
    // The note is the source's: an incoming link from a restricted record shows none.
    note: sourceVisible(row, direction) ? row.link.note : null,
    far: farEndView(row.far, visible),
  })
  const derived = (far: LinkFarEnd, direction: LinkDirection): LinkView => ({
    id: null,
    derived: true,
    kind: OWNED_BY_LINK_KIND,
    label: direction === 'outgoing' ? OWNED_BY_LABEL : OWNS_LABEL,
    direction,
    note: null,
    far: farEndView(far, visible),
  })

  const outgoing = ends.outgoing.slice(0, LINKS_LIST_MAX)
  const incoming = ends.incoming.slice(0, LINKS_LIST_MAX)
  const owned = ends.owned.slice(0, LINKS_LIST_MAX)

  return {
    outgoing: [...(ends.owner === null ? [] : [derived(ends.owner, 'outgoing')]), ...outgoing.map(stored('outgoing'))],
    incoming: [...owned.map((far) => derived(far, 'incoming')), ...incoming.map(stored('incoming'))],
    truncated: ends.outgoing.length > LINKS_LIST_MAX || ends.incoming.length > LINKS_LIST_MAX || ends.owned.length > LINKS_LIST_MAX,
  }
}

async function listForRecord(dependencies: LinkServiceDependencies, caller: RecordCaller, workspaceSlug: string, recordId: string): Promise<LinkOutcome<RecordLinks>> {
  const { db, registry } = dependencies

  // One snapshot for every read, so a link, its far end and the caller's scope all agree.
  // The reads run one after another: a transaction is one connection.
  return db.transaction(
    async (tx): Promise<LinkOutcome<RecordLinks>> => {
      const reached = await reachRecord(tx, registry, caller, { workspaceSlug, recordId }, 'read')

      if (reached.kind === 'refused') {
        return reached
      }

      const { scope, record } = reached.value
      // One more than shown says whether a list was cut short.
      const outgoing = await listLinkEnds(tx, scope, record, 'outgoing', LINKS_LIST_MAX + 1)
      const incoming = await listLinkEnds(tx, scope, record, 'incoming', LINKS_LIST_MAX + 1)
      const owner = await findOwnerEnd(tx, scope, record)
      const owned = record.type === PERSON_RECORD_TYPE ? await listOwnedEnds(tx, scope, record, LINKS_LIST_MAX + 1) : []
      const ends: LinkEnds = { outgoing, incoming, owner, owned }
      const farIds = [...outgoing.map((row) => row.far.id), ...incoming.map((row) => row.far.id), ...(owner === null ? [] : [owner.id]), ...owned.map((far) => far.id)]
      // A scoped read: a far end outside the scope never comes back, so it stays restricted.
      const summaries = new Map((await listRecordSummaries(tx, scope, [...new Set(farIds)])).map((summary) => [summary.id, summary]))
      // A restricted end may still be a current Person, whose name every member may see (decision 22).
      const hidden = [...new Set(farIds)].filter((id) => !summaries.has(id))
      const names = await listDirectoryPersonNamesById(tx, scope, hidden)
      const personNames = new Map(names.map((person) => [person.id, person.title]))

      return ok(toRecordLinks(registry, scope, record, withoutHiddenInScope(scope, ends, summaries), { summaries, personNames }))
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

const listChangesInputSchema = z
  .object({
    cursor: z.string().min(1).max(LINK_CHANGE_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.number().int().min(1).max(LINK_CHANGE_PAGE_LIMIT_MAX).optional(),
  })
  .strict()

async function listChanges(
  dependencies: LinkServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  input: ListLinkChangesInput,
): Promise<LinkOutcome<LinkChangePage>> {
  const { db, registry } = dependencies
  const parsed = parseInput(listChangesInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const before = parsed.value.cursor === undefined ? null : decodeLinkChangeCursor(parsed.value.cursor)

  if (parsed.value.cursor !== undefined && before === null) {
    return refused('invalid_input', [{ path: 'cursor', message: 'Pass back a nextCursor from an earlier page' }])
  }

  // One snapshot, so the record, its link changes, their far ends and the caller's scope all agree.
  return db.transaction(
    async (tx): Promise<LinkOutcome<LinkChangePage>> => {
      const reached = await reachRecord(tx, registry, caller, { workspaceSlug, recordId }, 'read')

      if (reached.kind === 'refused') {
        return reached
      }

      const { scope, record } = reached.value

      return ok(await readLinkChangePage(tx, { registry, scope, record }, { before, limit: parsed.value.limit ?? LINK_CHANGE_PAGE_LIMIT_DEFAULT }))
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

/** What a create would write, or why it may not. Reads only. */
interface PreparedLink {
  readonly reached: Reached
  readonly target: RecordRow
  readonly declared: RecordLinkDefinition
  readonly note: string | null
  readonly provenance: Provenance
}

async function prepareCreate(
  dependencies: LinkServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  sourceId: string,
  input: CreateLinkInput,
): Promise<LinkOutcome<PreparedLink>> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(createInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachRecord(dependencies.db, dependencies.registry, caller, { workspaceSlug, recordId: sourceId }, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  if (parsed.value.targetId === sourceId) {
    return refused('self_link')
  }

  // Scoped to every workspace the caller reaches: an unreachable target is not_found, like a missing one.
  const target = await findRecordInScope(dependencies.db, reached.value.scope, parsed.value.targetId)

  if (target === null) {
    return refused('not_found')
  }

  const declared = declaredLink(dependencies.registry, reached.value.record.type, parsed.value.kind, target.type)

  if (declared === null) {
    return refused('unknown_link_kind')
  }

  if (reached.value.record.archivedAt !== null || target.archivedAt !== null) {
    return refused('archived')
  }

  const note = parsed.value.note ?? null

  return ok({ reached: reached.value, target, declared, note: note === '' ? null : note, provenance: parsed.value })
}

/** What a write transaction gives back: what it wrote, or why it wrote nothing. */
type Committed<Value> = { readonly kind: 'written'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: LinkRefusal }

/** Runs a write, turning a known link constraint violation into its refusal. Anything else is thrown. */
async function refusingOnConstraint<Value>(write: () => Promise<Committed<Value>>): Promise<Committed<Value>> {
  try {
    return await write()
  } catch (error: unknown) {
    const refusal = classifyLinkConstraint(error)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/**
 * Checks, inside the write's transaction, that the caller may still write in
 * the source's workspace. The membership row is locked for share until
 * commit, so a removal or demotion waits for the write, and one that
 * committed first stops it. Null when the write may go ahead.
 */
async function writeAccessRefusal(tx: DatabaseExecutor, caller: RecordCaller, workspaceId: string): Promise<LinkRefusal | null> {
  const role = await lockActorForShare(tx, workspaceId, caller.actor)

  if (role === null) {
    return 'not_found'
  }

  return canWrite(role) ? null : 'forbidden'
}

/**
 * Checks, inside a create's transaction, that both ends are still there and
 * not archived, and that the caller can still see the target. Each is locked
 * for share until commit, so losing access to the target's workspace, or an
 * archive of either end, waits for the link, and one that committed first
 * stops it. Null when the link may be made.
 */
async function endsRefusal(tx: DatabaseExecutor, caller: RecordCaller, prepared: PreparedLink): Promise<LinkRefusal | null> {
  const { scope, record } = prepared.reached

  // Any role in the target's workspace is enough to link to it.
  if ((await lockActorForShare(tx, prepared.target.workspaceId, caller.actor)) === null) {
    return 'not_found'
  }

  for (const id of [record.id, prepared.target.id]) {
    const end = await lockLinkEndForShare(tx, scope, id)

    if (end === null) {
      return 'not_found'
    }

    if (end.archivedAt !== null) {
      return 'archived'
    }
  }

  return null
}

/**
 * For a link the source's type allows only once (`single`), locks the source
 * record inside the create's transaction, before `endsRefusal` locks it for
 * share, so two such creates from one source run one after the other. Null
 * when the lock is taken, or the type sets no limit.
 */
async function singleLinkLock(tx: DatabaseExecutor, prepared: PreparedLink): Promise<LinkRefusal | null> {
  if (prepared.declared.single !== true) {
    return null
  }

  const { scope, record } = prepared.reached

  return (await lockLinkSourceForNoKeyUpdate(tx, scope, record.id)) === null ? 'not_found' : null
}

/**
 * For a link the source's type allows only once, checks that the source makes
 * no such link yet. Runs after `singleLinkLock` and `endsRefusal`, so an
 * archived end answers `archived` first, and the same link made again answers
 * `link_exists`, as for any repeat. Every far end counts, archived or out of
 * the caller's sight; the registry keeps a single link off a type with
 * editor-only statuses, so the refusal never tells a viewer about a record
 * hidden from them (ADR-0011). Null when the link may be made.
 */
async function singleLinkRefusal(tx: DatabaseExecutor, prepared: PreparedLink): Promise<LinkRefusal | null> {
  if (prepared.declared.single !== true) {
    return null
  }

  const { scope, record } = prepared.reached
  const targets = await listLinkTargetsFromOfKind(tx, scope, record, { kind: prepared.declared.kind, targetType: prepared.declared.targetType })

  if (targets.includes(prepared.target.id)) {
    return 'link_exists'
  }

  return targets.length === 0 ? null : 'link_limit_reached'
}

/** The audit entry for a link: the kind and both ends' ids. Never a title or the note. */
function auditEntryFor(caller: RecordCaller, action: 'link.created' | 'link.deleted', link: LinkRow) {
  return {
    action,
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: link.workspaceId,
    targetId: link.id,
    details: { kind: link.kind, sourceId: link.sourceId, targetId: link.targetId },
  }
}

/** What the log stream gets about a link write: ids and the kind. */
function logFields(caller: RecordCaller, link: LinkRow): Readonly<Record<string, string>> {
  return { workspaceId: link.workspaceId, linkId: link.id, sourceId: link.sourceId, targetId: link.targetId, kind: link.kind, by: actorId(caller.actor) }
}

async function createLink(
  dependencies: LinkServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  sourceId: string,
  input: CreateLinkInput,
  options: WriteOptions,
): Promise<LinkOutcome<LinkView>> {
  const { db, logger } = dependencies
  const prepared = await prepareCreate(dependencies, caller, workspaceSlug, sourceId, input)

  if (prepared.kind === 'refused') {
    return prepared
  }

  const { reached, target, declared, note, provenance } = prepared.value

  if (writeRoute(caller, reached.record.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); a link from record ${reached.record.id} was routed elsewhere`)
  }

  const write = (): Promise<Committed<LinkRow>> =>
    refusingOnConstraint(() =>
      db.transaction(async (tx): Promise<Committed<LinkRow>> => {
        const denied =
          (await writeAccessRefusal(tx, caller, reached.record.workspaceId)) ??
          (await singleLinkLock(tx, prepared.value)) ??
          (await endsRefusal(tx, caller, prepared.value)) ??
          (await singleLinkRefusal(tx, prepared.value))

        if (denied !== null) {
          return { kind: 'refused', refusal: denied }
        }

        const now = dependencies.now()
        const link = await insertLink(tx, {
          id: randomUUID(),
          workspaceId: reached.record.workspaceId,
          sourceId: reached.record.id,
          targetId: target.id,
          kind: declared.kind,
          note,
          createdAt: now,
          createdBy: accountIdOf(caller.actor),
        })

        await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'link.created', link))
        await insertLinkChange(tx, linkChangeRow(caller, 'created', link, provenance, now))
        throwIfCancelled(options.signal)
        return { kind: 'written', value: link }
      }),
    )

  const written = await runCancellable(write, (): Committed<LinkRow> => ({ kind: 'refused', refusal: 'cancelled' }))

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  logger.info('links: created', logFields(caller, written.value))

  const targetWorkspace = reached.scope.workspaces.find((candidate) => candidate.id === target.workspaceId)

  // The target was read through the caller's scope, so its workspace is in it.
  if (targetWorkspace === undefined) {
    throw new Error(`Link ${written.value.id}: target ${target.id} is outside the scope it was read through`)
  }

  return ok({
    id: written.value.id,
    derived: false,
    kind: declared.kind,
    label: declared.label,
    direction: 'outgoing',
    note: written.value.note,
    far: {
      restricted: false,
      id: target.id,
      workspace: { id: targetWorkspace.id, slug: targetWorkspace.slug, name: targetWorkspace.name },
      type: target.type,
      title: target.title,
      status: target.status,
      archived: false,
    },
  })
}

/** The link a removal is for: its source record, in its workspace, and the link's id. */
interface LinkRemoval {
  readonly workspaceSlug: string
  readonly sourceId: string
  readonly linkId: string
}

async function removeLink(
  dependencies: LinkServiceDependencies,
  caller: RecordCaller,
  removal: LinkRemoval,
  input: RemoveLinkInput,
  options: WriteOptions,
): Promise<LinkOutcome<null>> {
  const { db, logger } = dependencies
  const { workspaceSlug, sourceId, linkId } = removal
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(removeInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const id = idSchema.safeParse(linkId)

  if (!id.success || findTextProblem(linkId) !== null) {
    return refused('not_found')
  }

  const reached = await reachRecord(db, dependencies.registry, caller, { workspaceSlug, recordId: sourceId }, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, record } = reached.value

  // An archived record cannot be changed, its links included. Restore it first.
  if (record.archivedAt !== null) {
    return refused('archived')
  }

  if (writeRoute(caller, record.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); a link removal from record ${record.id} was routed elsewhere`)
  }

  const write = (): Promise<Committed<LinkRow>> => db.transaction(async (tx): Promise<Committed<LinkRow>> => {
    const denied = await writeAccessRefusal(tx, caller, record.workspaceId)

    if (denied !== null) {
      return { kind: 'refused', refusal: denied }
    }

    const source = await lockLinkEndForShare(tx, scope, record.id)

    if (source === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    if (source.archivedAt !== null) {
      return { kind: 'refused', refusal: 'archived' }
    }

    const target = await lockLinkTargetForShare(tx, scope, record, id.data)

    if (target === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    // An archived target keeps its links too. Only a target the caller can see is checked:
    // refusing for a restricted one would tell them it is archived (ADR-0008). A draft page a
    // viewer of its workspace cannot see is restricted too (ADR-0011), so this reads through the scope.
    const targetVisible = (await findRecordInScope(tx, scope, target.targetId)) !== null

    if (targetVisible && target.targetArchivedAt !== null) {
      return { kind: 'refused', refusal: 'archived' }
    }

    const link = await deleteLinkFromSource(tx, scope, { workspaceId: record.workspaceId, sourceId: record.id, linkId: id.data })

    if (link === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'link.deleted', link))
    await insertLinkChange(tx, linkChangeRow(caller, 'deleted', link, parsed.value, dependencies.now()))
    throwIfCancelled(options.signal)
    return { kind: 'written', value: link }
  })

  const deleted = await runCancellable(write, (): Committed<LinkRow> => ({ kind: 'refused', refusal: 'cancelled' }))

  if (deleted.kind === 'refused') {
    return refused(deleted.refusal)
  }

  logger.info('links: deleted', logFields(caller, deleted.value))
  return ok(null)
}

