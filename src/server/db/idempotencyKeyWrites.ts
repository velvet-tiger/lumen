import { lt, lte } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { idempotencyKey } from './schema/index.ts'

/**
 * Writes to the `idempotency_key` table (ADR-0018). Pass the transaction of
 * the create the key is for, so both commit or neither does.
 */

export type NewIdempotencyKeyRow = typeof idempotencyKey.$inferInsert

/**
 * Takes the key for this create. Writes the row when the key is unused, or
 * when its row was written at or before `expiredBy`, which frees it. Gives
 * back false, writing nothing, when the key's row is newer: another create
 * has it. An insert of the same key in a transaction still open waits for
 * that transaction, so two creates with one key never both take it.
 */
export async function claimIdempotencyKey(tx: DatabaseExecutor, values: NewIdempotencyKeyRow, expiredBy: Date): Promise<boolean> {
  const claimed = await tx
    .insert(idempotencyKey)
    .values(values)
    .onConflictDoUpdate({
      target: [idempotencyKey.credentialId, idempotencyKey.key],
      set: {
        operation: values.operation,
        argumentsHash: values.argumentsHash,
        recordId: values.recordId,
        workspaceId: values.workspaceId,
        createdAt: values.createdAt,
      },
      setWhere: lte(idempotencyKey.createdAt, expiredBy),
    })
    .returning({ key: idempotencyKey.key })

  return claimed.length === 1
}

/** Deletes every key row written before `cutoff`. Gives back how many went. Safe to run again. */
export async function deleteIdempotencyKeysBefore(db: DatabaseExecutor, cutoff: Date): Promise<number> {
  // The driver's row count, so no key comes back to be counted.
  const deleted = await db.delete(idempotencyKey).where(lt(idempotencyKey.createdAt, cutoff))

  return deleted.count
}
