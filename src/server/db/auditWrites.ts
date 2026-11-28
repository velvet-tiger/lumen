import type { AuditWriter } from '../audit/record.ts'
import type { DatabaseExecutor } from './connection.ts'
import { auditEntry } from './schema/index.ts'

/**
 * The audit writer for Lumen's own Drizzle writes. Pass the transaction that
 * makes the change, so the entry commits or rolls back with it. Insert only:
 * nothing in Lumen updates or deletes an audit entry.
 */
export function drizzleAuditWriter(executor: DatabaseExecutor): AuditWriter {
  return {
    insert: async (row) => {
      await executor.insert(auditEntry).values(row)
    },
  }
}
