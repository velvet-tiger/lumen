import { and, lt, notExists, eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { oauthClient, oauthConnection } from './schema/index.ts'

/**
 * Deletes OAuth clients registered before `cutoff` that no person ever
 * approved: no connection names them, live or revoked (LIT-44, ADR-0019).
 * Open registration needs no sign-in, so without this the table only grows.
 * A client with any connection is kept, so the history of what a person
 * connected stays. The plugin's rows for a deleted client go with it
 * (foreign keys cascade). Gives back how many went. Safe to run again.
 */
export async function deleteUnusedOAuthClientsBefore(db: DatabaseExecutor, cutoff: Date): Promise<number> {
  const deleted = await db
    .delete(oauthClient)
    .where(
      and(
        lt(oauthClient.createdAt, cutoff),
        notExists(db.select({ id: oauthConnection.id }).from(oauthConnection).where(eq(oauthConnection.clientId, oauthClient.clientId))),
      ),
    )

  return deleted.count
}
