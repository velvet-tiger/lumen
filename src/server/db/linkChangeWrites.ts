import type { DatabaseExecutor } from './connection.ts'
import { recordLinkChange } from './schema/index.ts'

/**
 * Writes to the `record_link_change` table (ADR-0018). Pass the transaction
 * that made or removed the link, so the row commits with the change or not
 * at all. Rows are never changed or deleted after this: the database refuses
 * it (migration 0020).
 */

export type NewLinkChangeRow = typeof recordLinkChange.$inferInsert

export async function insertLinkChange(tx: DatabaseExecutor, values: NewLinkChangeRow): Promise<void> {
  await tx.insert(recordLinkChange).values(values)
}
