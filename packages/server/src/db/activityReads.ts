import { and, count, eq, gte, inArray, lt, ne, not, sql } from 'drizzle-orm'
import type { AnyColumn, SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { DatabaseExecutor } from './connection.ts'
import { actorAccountJoin, actorApiKeyJoin, actorClientJoin, actorConnectionJoin, onItsRecord, revisionWithActor } from './revisionReads.ts'
import type { RevisionWithActorRow } from './revisionReads.ts'
import type { RevisionSurface } from './revisionWrites.ts'
import { apiKeyTable, oauthClient, oauthConnection, record, recordRevision, user } from './schema/index.ts'
import { revisionEditorOnlyForViewer, withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of a workspace's activity (VEL-551): its revisions in one time window,
 * newest first, across every record the caller can see. Each read takes the
 * workspace and record conditions from the scope module, so a revision outside
 * the caller's reach is never read. A viewer never reads a draft-era revision
 * (ADR-0011), and the condition sits in the same statement as the rows.
 *
 * Changes nothing. Revisions made by the revisions migration (actor `system`)
 * are not activity, so they are left out.
 */

/** The credential kinds an agent acts through: an API key, or an MCP client a person connected. */
const AGENT_ACTOR_KINDS = ['api_key', 'oauth_grant'] as const

/** The workspace, window and type both reads of the feed take. The window is `from` inclusive and `to` exclusive. */
export interface ActivityWindowFilter {
  readonly workspaceId: string
  readonly from: Date
  readonly to: Date
  /** A record type's name, or null for every type. */
  readonly recordType: string | null
}

/** What the feed lists: the window, narrowed by how a change was made and by whom. */
export interface ActivityFilter extends ActivityWindowFilter {
  /** A surface, or null for every surface. */
  readonly surface: RevisionSurface | null
  /** One account's changes, or null for everyone's. */
  readonly actorAccountId: string | null
  /** True: changes made through an API key or an MCP client only. */
  readonly agentsOnly: boolean
}

/**
 * A row's place in the feed: its time to the microsecond in UTC, as Postgres
 * writes it, then its record and revision number. A cursor holds one.
 */
export interface ActivityPosition {
  readonly createdAt: string
  readonly recordId: string
  readonly revision: number
}

/**
 * What the feed needs of the revision before a row's own, to say what the
 * change did. Both are null when there is none.
 */
export interface PreviousRevision {
  readonly previousArchived: boolean | null
  /** As stored: the external references that revision held (ADR-0026). */
  readonly previousExternalRefs: unknown
}

/** A revision as the feed reads it, with its record's type, its position and what it followed. */
export interface ActivityRow extends RevisionWithActorRow, PreviousRevision {
  readonly recordType: string
  /** The row's `created_at` in the form `ActivityPosition.createdAt` takes. */
  readonly positionTime: string
}

const previousRevision = alias(recordRevision, 'previous_revision')

/** The revision before, of the same record in the same workspace, so it is in reach whenever the row is. */
const onPreviousRevision = and(
  eq(previousRevision.recordId, recordRevision.recordId),
  eq(previousRevision.workspaceId, recordRevision.workspaceId),
  eq(previousRevision.revision, sql`${recordRevision.revision} - 1`),
)

const activityColumns = {
  ...revisionWithActor,
  recordType: record.type,
  positionTime: sql<string>`to_char(${recordRevision.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  previousArchived: previousRevision.archived,
  previousExternalRefs: previousRevision.externalRefs,
}

/** The changes in the caller's reach and the window: to records they can see now, revisions made as drafts included. Each read decides about those. */
function inWindow(scope: WorkspaceScope, filter: ActivityWindowFilter): SQL | undefined {
  return and(
    withinScope(scope, recordRevision, filter.workspaceId),
    withinScope(scope, record, filter.workspaceId),
    ne(recordRevision.actorKind, 'system'),
    gte(recordRevision.createdAt, filter.from),
    lt(recordRevision.createdAt, filter.to),
    filter.recordType === null ? undefined : eq(record.type, filter.recordType),
  )
}

/** The filters on how a change was made and by whom. Only the list takes them (see `countHiddenActivity`). */
function madeBy(filter: ActivityFilter): SQL | undefined {
  return and(
    filter.surface === null ? undefined : eq(recordRevision.surface, filter.surface),
    filter.actorAccountId === null ? undefined : eq(recordRevision.actorAccountId, filter.actorAccountId),
    filter.agentsOnly ? inArray(recordRevision.actorKind, AGENT_ACTOR_KINDS) : undefined,
  )
}

/**
 * Newest first, with the null order `record_revision_workspace_feed_idx` has.
 * Plain `desc` means nulls first, and Postgres then sorts the whole window
 * instead of reading the index in order, although no column here is ever null.
 */
function newestFirst(column: AnyColumn): SQL {
  return sql`${column} desc nulls last`
}

/**
 * The rows after a position. The feed is ordered descending on each column, and
 * a row comparison is lexicographic, so this keeps exactly the older rows.
 */
function afterPosition(position: ActivityPosition): SQL {
  return sql`(${recordRevision.createdAt}, ${recordRevision.recordId}, ${recordRevision.revision}) < (${position.createdAt}::timestamptz, ${position.recordId}, ${position.revision})`
}

/** The statement `listActivity` runs. Exported so a test can check its plan. */
export function activityPageQuery(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  filter: ActivityFilter,
  page: { readonly after: ActivityPosition | null; readonly limit: number },
) {
  return db
    .select(activityColumns)
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .leftJoin(user, actorAccountJoin)
    .leftJoin(apiKeyTable, actorApiKeyJoin)
    .leftJoin(oauthConnection, actorConnectionJoin)
    .leftJoin(oauthClient, actorClientJoin)
    .leftJoin(previousRevision, onPreviousRevision)
    .where(and(inWindow(scope, filter), madeBy(filter), not(revisionEditorOnlyForViewer(scope)), page.after === null ? undefined : afterPosition(page.after)))
    .orderBy(newestFirst(recordRevision.createdAt), newestFirst(recordRevision.recordId), newestFirst(recordRevision.revision))
    .limit(page.limit)
}

/** A page of the feed, newest first. `limit` rows at most; the caller asks one more than it shows to learn whether there is a next page. */
export async function listActivity(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  filter: ActivityFilter,
  page: { readonly after: ActivityPosition | null; readonly limit: number },
): Promise<readonly ActivityRow[]> {
  return activityPageQuery(db, scope, filter, page)
}

/**
 * How many changes in the window, to records the caller can see, were made
 * while the record was a draft and so are kept from a viewer. Zero for
 * everyone else. A record that is a draft now is not counted: to a viewer it
 * does not exist, and a count would tell them it does (ADR-0011). Takes no
 * surface, person or agents filter: a count under one would tell a viewer who
 * made a hidden change, and how.
 */
export async function countHiddenActivity(db: DatabaseExecutor, scope: WorkspaceScope, filter: ActivityWindowFilter): Promise<number> {
  const [row] = await db
    .select({ hidden: count() })
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .where(and(inWindow(scope, filter), revisionEditorOnlyForViewer(scope)))

  return row?.hidden ?? 0
}
