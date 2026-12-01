import { z } from 'zod'

import type { DatabaseExecutor } from '../db/connection.ts'
import { listLinkChanges } from '../db/linkChangeReads.ts'
import type { LinkChangePosition, LinkChangeWithActorRow } from '../db/linkChangeReads.ts'
import type { LinkDirection } from '../db/linkReads.ts'
import { listDirectoryPersonNamesById } from '../db/personReads.ts'
import { listRecordSummaries } from '../db/recordReads.ts'
import type { RecordSummaryRow } from '../db/recordReads.ts'
import type { RevisionSurface } from '../db/revisionWrites.ts'
import { LINK_CHANGE_ACTIONS, REVISION_ACTOR_KINDS, REVISION_SURFACES } from '../db/schema/index.ts'
import type { VisibleRecord, WorkspaceScope } from '../db/workspaceScope.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import type { LinkEndView } from './links.ts'
import type { RevisionActorView, RevisionCredentialView } from './revisionHistory.ts'

/**
 * The link changes in a record's history (VEL-581, ADR-0018): each link made
 * or removed from the record or to it, with who, where from, why and from
 * what. The link service reaches the workspace and the record first, inside
 * one read-only snapshot; everything here works inside that reach. Knows
 * nothing about HTTP.
 *
 * The far end shows as it does in the Links panel (ADR-0008): in full when the
 * caller can see it, as a restricted record in its workspace when they cannot,
 * and as deleted when it no longer exists. A far end kept from the caller in
 * their own workspace, such as a draft page a viewer cannot see, leaves the
 * change out. So does a far end that no longer exists, for a caller with a
 * viewer role in any workspace they reach: a deleted record keeps no status
 * or workspace, so Lumen cannot tell whether they could have seen it. A
 * caller who is editor or owner everywhere they reach sees those changes.
 *
 * Provenance belongs to the link's source. A change made to the record from
 * a source the caller cannot see shows no id, actor, surface, summary or
 * sources. A source that is deleted takes its changes with it, so it never
 * shows here. The label falls back to the stored kind when the registry no
 * longer says, so history survives a change to the registry.
 *
 * A link change keeps no status. So a viewer sees the link changes made while
 * the record was a draft, though not its draft revisions (decision 91).
 */

export type LinkChangeAction = (typeof LINK_CHANGE_ACTIONS)[number]

/** The record at the far end of a link change. `deleted` is on every variant, so it is always the first thing to check. */
export type LinkChangeFarView = { readonly deleted: true } | (LinkEndView & { readonly deleted: false })

/** Who made the change, where from, why and from what. The source record's, so hidden when the caller cannot see the source. */
export interface LinkChangeProvenanceView {
  readonly actor: RevisionActorView
  readonly surface: RevisionSurface
  readonly summary: string | null
  readonly sources: readonly string[]
}

interface LinkChangeFacts {
  readonly action: LinkChangeAction
  readonly kind: string
  /** The label for this end: the source's label on an outgoing link, the target's on an incoming one. The stored kind when the registry no longer says. */
  readonly label: string
  readonly direction: LinkDirection
  readonly createdAt: Date
  readonly far: LinkChangeFarView
}

/**
 * One change. Its id and provenance are the source record's: both are null
 * when the change came from a record the caller cannot see, so nothing names
 * the source's row.
 */
export type LinkChangeView = LinkChangeFacts &
  ({ readonly id: string; readonly provenance: LinkChangeProvenanceView } | { readonly id: null; readonly provenance: null })

export interface LinkChangePage {
  /** Newest first. */
  readonly changes: readonly LinkChangeView[]
  /** Pass back to get the next page. Null on the last page. */
  readonly nextCursor: string | null
}

export interface ListLinkChangesInput {
  /** From a previous page's `nextCursor`. */
  readonly cursor?: string
  /** 1 to LINK_CHANGE_PAGE_LIMIT_MAX. */
  readonly limit?: number
}

export const LINK_CHANGE_PAGE_LIMIT_DEFAULT = 50
export const LINK_CHANGE_PAGE_LIMIT_MAX = 100

/**
 * A cursor is the last change's time, in ISO 8601 to the millisecond, a `~`
 * and the md5 of its id in hex. Never the id: a change from a source the
 * caller cannot see is shown without one.
 */
const CURSOR_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~([0-9a-f]{32})$/u

/** The length of every cursor this service makes: 24 characters of time, the `~` and 32 of hash. */
export const LINK_CHANGE_CURSOR_MAX_CHARACTERS = 57

/** The cursor for the page after `position`. Pure. */
export function encodeLinkChangeCursor(position: LinkChangePosition): string {
  return `${position.createdAt.toISOString()}~${position.tieKey}`
}

/** The position a cursor names, or null when it is not one this service made. Pure. */
export function decodeLinkChangeCursor(cursor: string): LinkChangePosition | null {
  const match = CURSOR_PATTERN.exec(cursor)
  const [, time, tieKey] = match ?? []

  if (time === undefined || tieKey === undefined) {
    return null
  }

  const createdAt = new Date(time)

  // A time that is not on the calendar, such as the 31st of February, does not come back as written.
  return !Number.isNaN(createdAt.getTime()) && createdAt.toISOString() === time ? { createdAt, tieKey } : null
}

const actionSchema = z.enum(LINK_CHANGE_ACTIONS)
// Link changes use a subset of the revision kinds and surfaces (`schema/linkChanges.ts`).
const actorKindSchema = z.enum(REVISION_ACTOR_KINDS)
const surfaceSchema = z.enum(REVISION_SURFACES)
const storedSourcesSchema = z.array(z.string().min(1))

/** Thrown when a stored link change breaks the shape Lumen writes. The database checks most of it, so this means a bug. */
export class StoredLinkChangeMismatchError extends Error {
  override readonly name = 'StoredLinkChangeMismatchError'
}

function parseStored<Output>(schema: z.ZodType<Output>, value: unknown, row: LinkChangeWithActorRow, what: string): Output {
  const parsed = schema.safeParse(value)

  if (!parsed.success) {
    throw new StoredLinkChangeMismatchError(`Link change ${row.change.id} of record ${row.change.recordId} has ${what} Lumen never writes: ${z.prettifyError(parsed.error)}`)
  }

  return parsed.data
}

/** The far end as the query found it, or null when that record no longer exists. */
interface FoundFarEnd {
  readonly id: string
  readonly type: string
  readonly workspace: { readonly id: string; readonly slug: string; readonly name: string }
}

/** The far end the row's join found. Pure. */
function foundFarEnd(row: LinkChangeWithActorRow): FoundFarEnd | null {
  const { farId, farType, farWorkspaceId, farWorkspaceSlug, farWorkspaceName } = row

  if (farId === null || farType === null || farWorkspaceId === null || farWorkspaceSlug === null || farWorkspaceName === null) {
    return null
  }

  return { id: farId, type: farType, workspace: { id: farWorkspaceId, slug: farWorkspaceSlug, name: farWorkspaceName } }
}

/** What the caller may see of the far ends: full summaries from a scoped read, and Person names from the directory-names exception. */
interface VisibleEnds {
  readonly summaries: ReadonlyMap<string, RecordSummaryRow>
  readonly personNames: ReadonlyMap<string, string>
}

/** A far end's view, as the Links panel shows it, or deleted. Pure. */
function farView(far: FoundFarEnd | null, visible: VisibleEnds): LinkChangeFarView {
  if (far === null) {
    return { deleted: true }
  }

  const summary = visible.summaries.get(far.id)

  if (summary === undefined) {
    return { deleted: false, restricted: true, workspace: far.workspace, personName: visible.personNames.get(far.id) ?? null }
  }

  return {
    deleted: false,
    restricted: false,
    id: summary.id,
    workspace: far.workspace,
    type: summary.type,
    title: summary.title,
    status: summary.status,
    archived: summary.archivedAt !== null,
  }
}

/**
 * The label for this end of the change. Unlike the Links panel, history does
 * not throw for a pair the registry no longer declares: a change outlives its
 * link, its far end and a change to the registry, so it falls back to the
 * stored kind. Pure.
 */
function labelFor(registry: RecordTypeRegistry, seenType: string, row: LinkChangeWithActorRow, far: FoundFarEnd | null, direction: LinkDirection): string {
  if (far === null) {
    return row.change.kind
  }

  const [sourceType, targetType] = direction === 'outgoing' ? [seenType, far.type] : [far.type, seenType]
  const declared = registry.find(sourceType)?.links.find((link) => link.kind === row.change.kind && link.targetType === targetType)

  if (declared === undefined) {
    return row.change.kind
  }

  return direction === 'outgoing' ? declared.label : declared.inverseLabel
}

/** The key a change was made through, for a change made by an API key. Pure. */
function credentialView(row: LinkChangeWithActorRow, kind: RevisionActorView['kind']): RevisionCredentialView | null {
  if (kind !== 'api_key' || row.change.actorCredentialId === null) {
    return null
  }

  return row.credentialRowId === null ? { name: null, deleted: true } : { name: row.credentialName, deleted: false }
}

/** The change's provenance. Pure. */
function provenanceView(row: LinkChangeWithActorRow): LinkChangeProvenanceView {
  const kind = parseStored(actorKindSchema, row.change.actorKind, row, 'an actor kind')

  return {
    actor: { kind, accountId: row.change.actorAccountId, name: row.actorName, credential: credentialView(row, kind) },
    surface: parseStored(surfaceSchema, row.change.surface, row, 'a surface'),
    summary: row.change.summary,
    sources: parseStored(storedSourcesSchema, row.change.sources, row, 'sources'),
  }
}

/** The record whose history is read: reached through the caller's scope, with its type for the labels. */
export interface SeenRecord extends VisibleRecord {
  readonly type: string
}

/** One stored change as the caller may see it. Pure. */
function toView(registry: RecordTypeRegistry, seen: SeenRecord, row: LinkChangeWithActorRow, visible: VisibleEnds): LinkChangeView {
  const direction: LinkDirection = row.change.recordId === seen.id ? 'outgoing' : 'incoming'
  const far = foundFarEnd(row)
  // An outgoing change's source is the record being read. An incoming change's source is the far end.
  const sourceVisible = direction === 'outgoing' || (far !== null && visible.summaries.has(far.id))
  const facts: LinkChangeFacts = {
    action: parseStored(actionSchema, row.change.action, row, 'an action'),
    kind: row.change.kind,
    label: labelFor(registry, seen.type, row, far, direction),
    direction,
    createdAt: row.change.createdAt,
    far: farView(far, visible),
  }

  return sourceVisible ? { ...facts, id: row.change.id, provenance: provenanceView(row) } : { ...facts, id: null, provenance: null }
}

/** Where a link history read is: the caller's scope and the record, already reached. */
export interface LinkHistoryTarget {
  readonly registry: RecordTypeRegistry
  readonly scope: WorkspaceScope
  readonly record: SeenRecord
}

/** A page of the link changes touching the record, newest first. Reads only: run it inside the reach's snapshot. */
export async function readLinkChangePage(
  db: DatabaseExecutor,
  target: LinkHistoryTarget,
  page: { readonly before: LinkChangePosition | null; readonly limit: number },
): Promise<LinkChangePage> {
  const { registry, scope, record } = target
  // One more than asked for says whether there is a next page.
  const rows = await listLinkChanges(db, scope, record, { before: page.before, limit: page.limit + 1 })
  const shown = rows.slice(0, page.limit)
  const farIds = [...new Set(shown.flatMap((row) => (row.farId === null ? [] : [row.farId])))]
  // A scoped read: a far end outside the scope never comes back, so it stays restricted.
  const summaries = new Map((await listRecordSummaries(db, scope, farIds)).map((summary) => [summary.id, summary]))
  // A restricted end may still be a current Person, whose name every member may see (decision 22).
  const names = await listDirectoryPersonNamesById(
    db,
    scope,
    farIds.filter((id) => !summaries.has(id)),
  )
  const visible: VisibleEnds = { summaries, personNames: new Map(names.map((person) => [person.id, person.title])) }
  // The read leaves out a far end kept from the caller in a workspace they reach, such as a draft page
  // for a viewer (`listLinkChanges`). This keeps the rule if the read ever stops doing so.
  const hiddenInScope = (row: LinkChangeWithActorRow) =>
    row.farId !== null && !summaries.has(row.farId) && scope.workspaces.some((candidate) => candidate.id === row.farWorkspaceId)
  const kept = shown.filter((row) => !hiddenInScope(row))
  // From a row that is shown, so a cursor never names a hidden change. If a page held only hidden
  // rows, which the read never gives, the list stops there rather than name one.
  const last = kept.at(-1)

  return {
    changes: kept.map((row) => toView(registry, record, row, visible)),
    nextCursor: rows.length > page.limit && last !== undefined ? encodeLinkChangeCursor({ createdAt: last.change.createdAt, tieKey: last.tieKey }) : null,
  }
}
