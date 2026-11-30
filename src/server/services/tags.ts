import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import type { AuditActor } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { TAG_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import { classifyTagConstraint } from '../db/tagConstraints.ts'
import { countTagUses, countVisibleTagUses, countWorkspaceTags, findTag, listTags } from '../db/tagReads.ts'
import type { TagRow } from '../db/tagReads.ts'
import { deleteTag, insertTag, lockTagCreation, lockTagForUpdate, renameTag, setTagArchived } from '../db/tagWrites.ts'
import type { TagTarget } from '../db/tagWrites.ts'
import { lockMembershipForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { findTextProblem, visibleNameSchema } from '../records/textRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { RecordCaller } from './records.ts'

/**
 * A workspace's tags (LIT-23, plan §5.2, ADR-0009): the areas of the
 * business its records belong to. Knows nothing about HTTP: the REST routes
 * and, later, the MCP tools call it.
 *
 * Any member reads the list. Editors and owners create, rename, archive,
 * restore and delete; a viewer gets `forbidden`. A workspace the caller
 * cannot reach, and a tag in one, is `not_found`, exactly like one that
 * does not exist.
 *
 * Names are normalised to NFC and may hold no control, zero-width or
 * text-direction character, so two names that look the same are the same.
 * They are unique in a workspace, ignoring case. A workspace has at most
 * TAGS_PER_WORKSPACE_MAX tags, archived ones included. A tag in use is archived,
 * not deleted: archiving hides it from pickers and leaves it on the records
 * that have it. Delete works only on a tag no record carries, archived
 * records included. A rename needs no expected revision: a tag is one name,
 * and the last rename wins. A rename to the name it has already changes
 * nothing and records nothing; a change of letter case is a rename.
 *
 * Putting tags on a record is a record change (`services/records.ts`).
 *
 * Every write commits with its audit entry, which names the tag by id only.
 * The log stream carries ids only too.
 */

export type TagRefusal =
  /** No such workspace or tag, or one the caller cannot reach. */
  | 'not_found'
  /** The caller is a viewer in the workspace. */
  | 'forbidden'
  /** The input has the wrong shape. `issues` says where. */
  | 'invalid_input'
  /** Another tag in the workspace has this name, ignoring case. */
  | 'tag_name_taken'
  /** Create only: the workspace has TAGS_PER_WORKSPACE_MAX tags, archived ones included. */
  | 'tag_limit_reached'
  /** Delete only: a record carries the tag. Archive it instead. */
  | 'tag_in_use'
  | 'already_archived'
  /** Restore needs an archived tag. */
  | 'not_archived'

type Refused = { readonly kind: 'refused'; readonly refusal: TagRefusal; readonly issues: readonly RecordIssue[] }

export type TagOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

/** A tag as callers see it. */
export interface TagView {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly archived: boolean
  /** How many records carry it, archived records included. A tag with none can be deleted. */
  readonly records: number
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface ListTagsInput {
  /** Archived tags too, listed after the current ones. Left out: current tags only. */
  readonly includeArchived?: boolean
}

export interface TagNameInput {
  /** 1 to TAG_NAME_MAX_CHARACTERS after trimming. */
  readonly name: string
}

export interface TagServiceDependencies {
  readonly db: Database
  /** For the statuses a viewer may not see, which the use counts leave out (ADR-0011). */
  readonly registry: RecordTypeRegistry
  readonly logger: Logger
  readonly now: () => Date
}

export interface TagService {
  /** By name, ignoring case. */
  readonly list: (caller: RecordCaller, workspaceSlug: string, input: ListTagsInput) => Promise<TagOutcome<readonly TagView[]>>
  readonly create: (caller: RecordCaller, workspaceSlug: string, input: TagNameInput) => Promise<TagOutcome<TagView>>
  readonly rename: (caller: RecordCaller, workspaceSlug: string, tagId: string, input: TagNameInput) => Promise<TagOutcome<TagView>>
  readonly archive: (caller: RecordCaller, workspaceSlug: string, tagId: string) => Promise<TagOutcome<TagView>>
  readonly restore: (caller: RecordCaller, workspaceSlug: string, tagId: string) => Promise<TagOutcome<TagView>>
  /** Only a tag no record carries. Gone for good. */
  readonly remove: (caller: RecordCaller, workspaceSlug: string, tagId: string) => Promise<TagOutcome<null>>
}

/** The most tags one workspace may have, archived ones included. Far past any real list; it stops a runaway script. */
export const TAGS_PER_WORKSPACE_MAX = 500

const nameInputSchema = z.object({ name: visibleNameSchema(TAG_NAME_MAX_CHARACTERS) }).strict()
const listInputSchema = z.object({ includeArchived: z.boolean().optional() }).strict()
const idSchema = z.string().min(1).max(200)

function refused(refusal: TagRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** Parses an input at the service boundary, refusing text Postgres would refuse first. */
function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): TagOutcome<Output> {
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

function actorOf(caller: RecordCaller): AuditActor {
  return { kind: 'account', accountId: caller.account.id, email: caller.account.email }
}

function toView(row: TagRow, records: number): TagView {
  return { id: row.id, workspaceId: row.workspaceId, name: row.name, archived: row.archivedAt !== null, records, createdAt: row.createdAt, updatedAt: row.updatedAt }
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
}

/** The workspace, if the caller can reach it, or why not. Writes need editor or owner. */
async function reach(
  dependencies: Pick<TagServiceDependencies, 'db' | 'registry'>,
  caller: RecordCaller,
  workspaceSlug: string,
  access: 'read' | 'write',
): Promise<TagOutcome<Reached>> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.account.id, editorOnlyStatusesOf(dependencies.registry))
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  return ok({ scope, workspace })
}

/** What a write transaction gives back: what it wrote, or why it wrote nothing. */
type Committed<Value> = { readonly kind: 'written'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: TagRefusal }

/** Runs a write, turning a known tag constraint violation into its refusal. Anything else is thrown. */
async function refusingOnConstraint<Value>(write: () => Promise<Committed<Value>>): Promise<Committed<Value>> {
  try {
    return await write()
  } catch (error: unknown) {
    const refusal = classifyTagConstraint(error, 'tag')

    // `tag_invalid` belongs to record writes, which this service never makes.
    if (refusal === null || refusal === 'tag_invalid') {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/**
 * Checks, inside the write's transaction, that the caller may still write
 * in the workspace. The membership row is locked for share until commit, so
 * a removal or demotion waits for the write, and one that committed first
 * stops it. Null when the write may go ahead.
 */
async function writeAccessRefusal(tx: DatabaseExecutor, caller: RecordCaller, workspaceId: string): Promise<TagRefusal | null> {
  const role = await lockMembershipForShare(tx, workspaceId, caller.account.id)

  if (role === null) {
    return 'not_found'
  }

  return canWrite(role) ? null : 'forbidden'
}

type TagAction = 'tag.created' | 'tag.renamed' | 'tag.archived' | 'tag.restored' | 'tag.deleted'

/** The audit entry for a tag write: the tag's id and nothing else. */
function auditEntryFor(caller: RecordCaller, action: TagAction, row: TagRow) {
  return { action, actor: actorOf(caller), surface: caller.surface, workspaceId: row.workspaceId, targetId: row.id, details: {} }
}

function logFields(caller: RecordCaller, row: TagRow): Readonly<Record<string, string>> {
  return { workspaceId: row.workspaceId, tagId: row.id, by: caller.account.id }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createTagService(dependencies: TagServiceDependencies): TagService {
  return {
    list: (caller, workspaceSlug, input) => listWorkspaceTags(dependencies, caller, workspaceSlug, input),
    create: (caller, workspaceSlug, input) => createTag(dependencies, caller, workspaceSlug, input),
    rename: (caller, workspaceSlug, tagId, input) => renameWorkspaceTag(dependencies, caller, workspaceSlug, tagId, input),
    archive: (caller, workspaceSlug, tagId) => moveTag(dependencies, caller, workspaceSlug, tagId, 'archived'),
    restore: (caller, workspaceSlug, tagId) => moveTag(dependencies, caller, workspaceSlug, tagId, 'active'),
    remove: (caller, workspaceSlug, tagId) => removeTag(dependencies, caller, workspaceSlug, tagId),
  }
}

async function listWorkspaceTags(dependencies: TagServiceDependencies, caller: RecordCaller, workspaceSlug: string, input: ListTagsInput): Promise<TagOutcome<readonly TagView[]>> {
  const parsed = parseInput(listInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const rows = await listTags(dependencies.db, reached.value.scope, reached.value.workspace.id, parsed.value.includeArchived ?? false)
  const views = rows.map((row) => toView(row.tag, row.records))

  // Current tags first, so a picker built from the list reads naturally. Each part keeps the name order.
  return ok([...views.filter((view) => !view.archived), ...views.filter((view) => view.archived)])
}

async function createTag(dependencies: TagServiceDependencies, caller: RecordCaller, workspaceSlug: string, input: TagNameInput): Promise<TagOutcome<TagView>> {
  const { db, logger } = dependencies
  const parsed = parseInput(nameInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const workspaceId = reached.value.workspace.id
  const written = await refusingOnConstraint(() =>
    db.transaction(async (tx): Promise<Committed<TagRow>> => {
      const denied = await writeAccessRefusal(tx, caller, workspaceId)

      if (denied !== null) {
        return { kind: 'refused', refusal: denied }
      }

      await lockTagCreation(tx, workspaceId)

      if ((await countWorkspaceTags(tx, reached.value.scope, workspaceId)) >= TAGS_PER_WORKSPACE_MAX) {
        return { kind: 'refused', refusal: 'tag_limit_reached' }
      }

      const now = dependencies.now()
      const row = await insertTag(tx, { id: randomUUID(), workspaceId, name: parsed.value.name, createdAt: now, updatedAt: now })

      await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'tag.created', row))
      return { kind: 'written', value: row }
    }),
  )

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  logger.info('tags: created', logFields(caller, written.value))
  return ok(toView(written.value, 0))
}

/** The workspace and tag a change is about, or why not. A malformed id is `not_found`, like a missing tag. */
async function reachTag(dependencies: Pick<TagServiceDependencies, 'db' | 'registry'>, caller: RecordCaller, workspaceSlug: string, tagId: string): Promise<TagOutcome<Reached & { readonly target: TagTarget }>> {
  const id = idSchema.safeParse(tagId)

  if (!id.success || findTextProblem(tagId) !== null) {
    return refused('not_found')
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const found = await findTag(dependencies.db, reached.value.scope, reached.value.workspace.id, id.data)

  return found === null ? refused('not_found') : ok({ ...reached.value, target: { workspaceId: found.workspaceId, tagId: found.id } })
}

/** A change that found nothing to do: the tag as it is, with no audit entry. */
interface Unchanged {
  readonly unchanged: TagRow
}

/**
 * Runs one change to an existing tag in a transaction with its audit entry,
 * and gives back the tag as it is after. `change` gives back the new row, a
 * refusal, or `unchanged` when there was nothing to do, and is run with
 * write access checked again inside the transaction.
 */
async function changeTag(
  dependencies: TagServiceDependencies,
  caller: RecordCaller,
  reached: Reached & { readonly target: TagTarget },
  action: TagAction,
  change: (tx: DatabaseExecutor) => Promise<TagRow | TagRefusal | Unchanged>,
): Promise<TagOutcome<TagView>> {
  const { db, logger } = dependencies
  let changed = true
  const written = await refusingOnConstraint(() =>
    db.transaction(async (tx): Promise<Committed<TagView>> => {
      const denied = await writeAccessRefusal(tx, caller, reached.target.workspaceId)

      if (denied !== null) {
        return { kind: 'refused', refusal: denied }
      }

      const row = await change(tx)

      if (typeof row === 'string') {
        return { kind: 'refused', refusal: row }
      }

      if ('unchanged' in row) {
        changed = false
        return { kind: 'written', value: toView(row.unchanged, await countVisibleTagUses(tx, reached.scope, row.unchanged.workspaceId, row.unchanged.id)) }
      }

      await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, action, row))
      return { kind: 'written', value: toView(row, await countVisibleTagUses(tx, reached.scope, row.workspaceId, row.id)) }
    }),
  )

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  if (!changed) {
    return ok(written.value)
  }

  logger.info(`tags: ${action.slice('tag.'.length)}`, { workspaceId: written.value.workspaceId, tagId: written.value.id, by: caller.account.id })
  return ok(written.value)
}

async function renameWorkspaceTag(
  dependencies: TagServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  tagId: string,
  input: TagNameInput,
): Promise<TagOutcome<TagView>> {
  const parsed = parseInput(nameInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachTag(dependencies, caller, workspaceSlug, tagId)

  if (reached.kind === 'refused') {
    return reached
  }

  return changeTag(dependencies, caller, reached.value, 'tag.renamed', async (tx) => {
    const current = await lockTagForUpdate(tx, reached.value.scope, reached.value.target)

    if (current === null) {
      return 'not_found'
    }

    // An exact match only: "hr" to "HR" is a real rename.
    if (current.name === parsed.value.name) {
      return { unchanged: current }
    }

    const row = await renameTag(tx, reached.value.scope, reached.value.target, parsed.value.name, dependencies.now())

    return row ?? 'not_found'
  })
}

/** Archives a tag (`to: 'archived'`) or restores it (`to: 'active'`). */
async function moveTag(
  dependencies: TagServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  tagId: string,
  to: 'archived' | 'active',
): Promise<TagOutcome<TagView>> {
  const reached = await reachTag(dependencies, caller, workspaceSlug, tagId)

  if (reached.kind === 'refused') {
    return reached
  }

  const archiving = to === 'archived'

  return changeTag(dependencies, caller, reached.value, archiving ? 'tag.archived' : 'tag.restored', async (tx) => {
    const now = dependencies.now()
    const row = await setTagArchived(tx, reached.value.scope, reached.value.target, archiving ? now : null, now)

    if (row !== null) {
      return row
    }

    // Nothing changed: the tag is gone, or already in the state asked for.
    const current = await findTag(tx, reached.value.scope, reached.value.target.workspaceId, reached.value.target.tagId)

    if (current === null) {
      return 'not_found'
    }

    return archiving ? 'already_archived' : 'not_archived'
  })
}

async function removeTag(dependencies: TagServiceDependencies, caller: RecordCaller, workspaceSlug: string, tagId: string): Promise<TagOutcome<null>> {
  const { db, logger } = dependencies
  const reached = await reachTag(dependencies, caller, workspaceSlug, tagId)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, target } = reached.value
  const deleted = await refusingOnConstraint(() =>
    db.transaction(async (tx): Promise<Committed<TagRow>> => {
      const denied = await writeAccessRefusal(tx, caller, target.workspaceId)

      if (denied !== null) {
        return { kind: 'refused', refusal: denied }
      }

      // Locked first: a record write adding the tag holds it for share, so it has committed, and is counted, before this runs.
      if ((await lockTagForUpdate(tx, scope, target)) === null) {
        return { kind: 'refused', refusal: 'not_found' }
      }

      if ((await countTagUses(tx, scope, target.workspaceId, target.tagId)) > 0) {
        return { kind: 'refused', refusal: 'tag_in_use' }
      }

      const row = await deleteTag(tx, scope, target)

      if (row === null) {
        return { kind: 'refused', refusal: 'not_found' }
      }

      await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'tag.deleted', row))
      return { kind: 'written', value: row }
    }),
  )

  if (deleted.kind === 'refused') {
    return refused(deleted.refusal)
  }

  logger.info('tags: deleted', logFields(caller, deleted.value))
  return ok(null)
}
