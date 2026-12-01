import { and, desc, eq, lt, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { apiKeyTable, record, recordLinkChange, user, workspace } from './schema/index.ts'
import { linkChangeFarEndShown, linkChangesTouching } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the link changes touching a record (VEL-581, ADR-0018), under the
 * scope module's `linkChangesTouching` exception. Each row comes with the
 * record at its far end, if it still exists: its id, type and workspace only,
 * as for a link (`linkReads.ts`). Never its title. The actor's name and the
 * API key's name are read now, as for revisions (`revisionReads.ts`).
 * Changes nothing.
 */

export type LinkChangeRow = typeof recordLinkChange.$inferSelect

export interface LinkChangeWithActorRow {
  readonly change: LinkChangeRow
  /** The actor's account name now, or null when the account is gone. */
  readonly actorName: string | null
  /** The id of the API key row the change's credential id names, or null when there is no such row. */
  readonly credentialRowId: string | null
  readonly credentialName: string | null
  readonly farId: string | null
  readonly farType: string | null
  readonly farWorkspaceId: string | null
  readonly farWorkspaceSlug: string | null
  readonly farWorkspaceName: string | null
  /** `md5(id)`, which breaks ties between changes at the same time, and goes in the cursor. */
  readonly tieKey: string
}

/**
 * Where a page starts: after the row with this time and tie key, in
 * newest-first order. The tie key is `md5(id)`, a one-way hash, so a cursor
 * never names a row's id, not even a change whose id the caller is not shown.
 */
export interface LinkChangePosition {
  readonly createdAt: Date
  readonly tieKey: string
}

export interface LinkChangePageQuery {
  /** Only changes after this one, newest first. Null: from the newest. */
  readonly before: LinkChangePosition | null
  readonly limit: number
}

/** The end of the change that is not `seen`: the target for a change `seen` made, the source for one made to it. */
function farEndId(seen: VisibleRecord): SQL {
  return sql`case when ${recordLinkChange.recordId} = ${seen.id} then ${recordLinkChange.targetId} else ${recordLinkChange.recordId} end`
}

/** Orders changes at the same time. Ties are rare, so it needs no index. */
const tieKey = sql<string>`md5(${recordLinkChange.id})`

/**
 * Older than `before` in (created_at desc, md5(id) desc) order. Link changes are
 * written with times from the service clock, in whole milliseconds, so a
 * JavaScript Date holds the stored time exactly.
 */
function olderThan(before: LinkChangePosition): SQL | undefined {
  return or(lt(recordLinkChange.createdAt, before.createdAt), and(eq(recordLinkChange.createdAt, before.createdAt), sql`${tieKey} < ${before.tieKey}`))
}

/**
 * A page of the link changes touching `seen`, newest first, at most `limit`.
 * A change whose far end sits in a workspace the caller reaches but is kept
 * from them there, such as a draft page a viewer cannot see (ADR-0011), is
 * left out: shown as restricted, it would tell them the record exists. A far
 * end that no longer exists comes back, with null far columns, only to a
 * caller who is editor or owner in every workspace they reach
 * (`linkChangeFarEndShown`).
 */
export async function listLinkChanges(db: DatabaseExecutor, scope: WorkspaceScope, seen: VisibleRecord, page: LinkChangePageQuery): Promise<readonly LinkChangeWithActorRow[]> {
  return db
    .select({
      change: recordLinkChange,
      actorName: user.name,
      credentialRowId: apiKeyTable.id,
      credentialName: apiKeyTable.name,
      farId: record.id,
      farType: record.type,
      farWorkspaceId: workspace.id,
      farWorkspaceSlug: workspace.slug,
      farWorkspaceName: workspace.name,
      tieKey,
    })
    .from(recordLinkChange)
    .leftJoin(record, eq(record.id, farEndId(seen)))
    .leftJoin(workspace, eq(workspace.id, record.workspaceId))
    .leftJoin(user, eq(user.id, recordLinkChange.actorAccountId))
    .leftJoin(apiKeyTable, eq(apiKeyTable.id, recordLinkChange.actorCredentialId))
    .where(
      and(
        linkChangesTouching(scope, seen),
        linkChangeFarEndShown(scope),
        page.before === null ? undefined : olderThan(page.before),
      ),
    )
    .orderBy(desc(recordLinkChange.createdAt), desc(tieKey))
    .limit(page.limit)
}
