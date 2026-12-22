import { and, eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { idempotencyKey } from './schema/index.ts'

/**
 * Reads of the `idempotency_key` table (ADR-0018). A key is read by the
 * credential that sent it and the key itself, never by workspace: the record
 * a replay answers with is then read through the caller's scope, so a key
 * never shows a record the caller can no longer reach. Changes nothing.
 */

export type IdempotencyKeyRow = typeof idempotencyKey.$inferSelect

/** The row for this credential and key, whatever its age, or null. */
export async function findIdempotencyKey(db: DatabaseExecutor, credentialId: string, key: string): Promise<IdempotencyKeyRow | null> {
  const [row] = await db
    .select()
    .from(idempotencyKey)
    .where(and(eq(idempotencyKey.credentialId, credentialId), eq(idempotencyKey.key, key)))
    .limit(1)

  return row ?? null
}
