import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

import { workspace } from './workspaces.ts'

/**
 * Idempotency keys (VEL-545, ADR-0018): what a create made for a key, so the
 * same create sent again makes nothing new and answers with what it made.
 *
 * A key belongs to the credential that sent it. The primary key is the pair
 * (credential, key), so two credentials never share a key. The row is written
 * in the same transaction as the create, so a create and its key commit or
 * roll back together.
 *
 * `arguments_hash` is the SHA-256 of the create's arguments as canonical JSON,
 * without the key. The same key with other arguments is refused. A row counts
 * for 24 hours (`IDEMPOTENCY_KEY_LIFETIME_MS`); after that the key is free
 * again, and a job deletes old rows.
 *
 * `record_id` has no key: the record may be deleted while its key row lives
 * on, and a replay then answers not found. The workspace key restricts, like
 * every other workspace-owned table.
 */

/** The longest idempotency key. */
export const IDEMPOTENCY_KEY_MAX_CHARACTERS = 200

/** The operations a key can belong to. Only a record create takes a key now. */
export const IDEMPOTENT_OPERATIONS = ['record.create'] as const

const oneOfOperations = sql.raw(`operation in (${IDEMPOTENT_OPERATIONS.map((operation) => `'${operation}'`).join(', ')})`)

export const idempotencyKey = pgTable(
  'idempotency_key',
  {
    // The credential that sent it: an API key's id, or an OAuth connection's
    // id (VEL-550, ADR-0019). Both are random UUIDs, so they never collide. No
    // foreign key, since it names one of two tables. Triggers (migration 0022)
    // delete a credential's keys with it, as the old cascade did.
    credentialId: text().notNull(),
    key: text().notNull(),
    operation: text().notNull(),
    // Hex SHA-256 of the arguments as canonical JSON, without the key.
    argumentsHash: text().notNull(),
    recordId: text().notNull(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'idempotency_key_pkey', columns: [table.credentialId, table.key] }),
    // The purge job deletes by age.
    index('idempotency_key_created_at_idx').on(table.createdAt),
    check('idempotency_key_key_check', sql.raw(`length(key) between 1 and ${IDEMPOTENCY_KEY_MAX_CHARACTERS}`)),
    check('idempotency_key_operation_check', oneOfOperations),
    check('idempotency_key_arguments_hash_check', sql`arguments_hash ~ '^[0-9a-f]{64}$'`),
  ],
)
