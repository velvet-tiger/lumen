import { and, eq, inArray, lt, notExists } from 'drizzle-orm'

import type { Database } from './connection.ts'
import { oauthClient, oauthConnection } from './schema/index.ts'

/**
 * Deletes OAuth clients registered before `cutoff` that no person ever
 * approved: no connection names them, live or revoked (VEL-550, ADR-0019).
 * Open registration needs no sign-in, so without this the table only grows.
 * A client with any connection is kept, so the history of what a person
 * connected stays. The plugin's rows for a deleted client go with it
 * (foreign keys cascade). Gives back how many went. Safe to run again.
 *
 * Candidates are locked FOR UPDATE SKIP LOCKED, and deleted by id in the
 * same transaction. An approval inserting a connection holds a key-share
 * lock on its client, so a client being approved right now is skipped, not
 * waited on. If the purge locks first, the approval's foreign key check waits
 * and then fails, and the approval answers a refusal. `oauth_connection` does
 * not cascade from the client, so a connection is never deleted here.
 */
export async function deleteUnusedOAuthClientsBefore(db: Database, cutoff: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: oauthClient.id })
      .from(oauthClient)
      .where(
        and(
          lt(oauthClient.createdAt, cutoff),
          notExists(tx.select({ id: oauthConnection.id }).from(oauthConnection).where(eq(oauthConnection.clientId, oauthClient.clientId))),
        ),
      )
      .for('update', { skipLocked: true })

    if (candidates.length === 0) {
      return 0
    }

    const deleted = await tx.delete(oauthClient).where(
      inArray(
        oauthClient.id,
        candidates.map((candidate) => candidate.id),
      ),
    )

    return deleted.count
  })
}
