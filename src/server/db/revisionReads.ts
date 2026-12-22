import { and, count, desc, eq, lt, not } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { apiKeyTable, oauthClient, oauthConnection, record, recordRevision, user } from './schema/index.ts'
import { revisionEditorOnlyForViewer, withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of a record's revisions (ADR-0013). Each read joins the revision to
 * its record and takes both workspace conditions from the scope module, so a
 * revision of a record the caller cannot read is never read. A viewer never
 * reads a revision made while the record was in an editor-only status, such
 * as a draft Page (ADR-0011): the condition is part of the same statement.
 *
 * The actor's name is read from their account now, not stored: no account
 * details are copied into history. So are the names of the API key or MCP
 * client that acted for them, and the host an MCP client asked from. Changes
 * nothing.
 */

export type RevisionRow = typeof recordRevision.$inferSelect

/**
 * A revision with its actor's account name, or null when the account is gone
 * or there was none. Also the names of the credential that acted for the
 * account: its API key row, or its OAuth connection row for an MCP client.
 */
export interface RevisionWithActorRow {
  readonly revision: RevisionRow
  readonly actorName: string | null
  /** The id of the API key row the revision's credential id names, or null when there is no such row: none was named, or it is deleted. */
  readonly credentialRowId: string | null
  /** That key's name, which a person may leave out. */
  readonly credentialName: string | null
  /** The id of the OAuth connection row the revision's credential id names, or null when there is no such row: none was named, or it is deleted. */
  readonly connectionRowId: string | null
  /** The MCP client's name, which a client may leave out. */
  readonly clientName: string | null
  /** The host the connection's client asked from, shown on its consent page. */
  readonly clientHost: string | null
}

/** The columns every revision read selects: the revision, its actor's name, and the names of the credential that acted for it. */
export const revisionWithActor = {
  revision: recordRevision,
  actorName: user.name,
  credentialRowId: apiKeyTable.id,
  credentialName: apiKeyTable.name,
  connectionRowId: oauthConnection.id,
  clientName: oauthClient.name,
  clientHost: oauthConnection.clientHost,
}

export interface RevisionPageQuery {
  readonly workspaceId: string
  readonly recordId: string
  /** Only revisions older than this one. Null: from the newest. */
  readonly before: number | null
  readonly limit: number
}

/** The revisions of this record the caller may see. Matches nothing unless the record itself is in their scope. */
function visibleRevisionsOf(scope: WorkspaceScope, workspaceId: string, recordId: string): SQL | undefined {
  return and(
    withinScope(scope, recordRevision, workspaceId),
    withinScope(scope, record, workspaceId),
    eq(recordRevision.recordId, recordId),
    not(revisionEditorOnlyForViewer(scope)),
  )
}

/** The revision joined to its record, so the scope's record rules apply to it. */
export const onItsRecord = and(eq(record.id, recordRevision.recordId), eq(record.workspaceId, recordRevision.workspaceId))

/** The revision's account. Shared with the activity reads, so both read the same actor. */
export const actorAccountJoin = eq(user.id, recordRevision.actorAccountId)

/** The API key that acted. Only for a revision an API key made, so a credential id is read as the kind it belongs to. */
export const actorApiKeyJoin = and(eq(recordRevision.actorKind, 'api_key'), eq(apiKeyTable.id, recordRevision.actorCredentialId))

/** The OAuth connection that acted. Only for a revision an MCP client made, for the same reason. */
export const actorConnectionJoin = and(eq(recordRevision.actorKind, 'oauth_grant'), eq(oauthConnection.id, recordRevision.actorCredentialId))

/** The MCP client a connection names. */
export const actorClientJoin = eq(oauthClient.clientId, oauthConnection.clientId)

function revisionWithActorQuery(db: DatabaseExecutor) {
  return db
    .select(revisionWithActor)
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .leftJoin(user, actorAccountJoin)
    .leftJoin(apiKeyTable, actorApiKeyJoin)
    .leftJoin(oauthConnection, actorConnectionJoin)
    .leftJoin(oauthClient, actorClientJoin)
}

/** A page of a record's revisions the caller may see, newest first. */
export async function listRevisions(db: DatabaseExecutor, scope: WorkspaceScope, query: RevisionPageQuery): Promise<readonly RevisionWithActorRow[]> {
  return revisionWithActorQuery(db)
    .where(and(visibleRevisionsOf(scope, query.workspaceId, query.recordId), query.before === null ? undefined : lt(recordRevision.revision, query.before)))
    .orderBy(desc(recordRevision.revision))
    .limit(query.limit)
}

/**
 * How many of a record's revisions the caller may not see: those a viewer
 * is kept from. Zero for anyone else, and when the record is out of scope.
 */
export async function countHiddenRevisions(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, recordId: string): Promise<number> {
  const [row] = await db
    .select({ hidden: count() })
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .where(
      and(
        withinScope(scope, recordRevision, workspaceId),
        withinScope(scope, record, workspaceId),
        eq(recordRevision.recordId, recordId),
        revisionEditorOnlyForViewer(scope),
      ),
    )

  return row?.hidden ?? 0
}

/** One revision of a record, if the caller may see it. */
export async function findRevision(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly revision: number },
): Promise<RevisionWithActorRow | null> {
  const [row] = await revisionWithActorQuery(db)
    .where(and(visibleRevisionsOf(scope, target.workspaceId, target.recordId), eq(recordRevision.revision, target.revision)))
    .limit(1)

  return row ?? null
}
