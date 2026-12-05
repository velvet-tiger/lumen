import { sql } from 'drizzle-orm'
import { check, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

import { workspace } from './workspaces.ts'

/**
 * A workspace's connection to Kelpie Cloud (VEL-556, plan §8, ADR-0024). One
 * row per workspace, so a workspace has at most one connection.
 *
 * `sealed_key` holds the Kelpie workspace key, encrypted under
 * SECRET_ENCRYPTION_KEY (`src/server/crypto/secretCipher.ts`). It is null
 * while the connection is disconnected, and so are the last four characters.
 * The address is kept on a disconnect, so reconnecting needs only the key.
 *
 * `status` is what the last check found. `last_failure` holds the code of the
 * last failed check, never a message or the key.
 */

export const KELPIE_CONNECTION_STATUSES = ['working', 'failing', 'disconnected'] as const

export type KelpieConnectionStatus = (typeof KELPIE_CONNECTION_STATUSES)[number]

/** The characters of the workspace key that the connection shows, so an owner can tell keys apart. */
export const KELPIE_KEY_LAST_FOUR_LENGTH = 4

const oneOfStatuses = sql.raw(`status in (${KELPIE_CONNECTION_STATUSES.map((status) => `'${status}'`).join(', ')})`)

export const kelpieConnection = pgTable(
  'kelpie_connection',
  {
    workspaceId: text()
      .primaryKey()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    // An origin only: scheme, host and port. The service refuses anything else (`kelpie/kelpieAddress.ts`).
    baseUrl: text().notNull(),
    sealedKey: text(),
    keyLastFour: text(),
    status: text().$type<KelpieConnectionStatus>().notNull(),
    kelpieWorkspaceId: text(),
    kelpieWorkspaceName: text(),
    lastFailure: text(),
    lastCheckedAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('kelpie_connection_status_check', oneOfStatuses),
    // A key is held exactly when the connection is not disconnected, and its last four go with it.
    check('kelpie_connection_key_check', sql`(${table.status} = 'disconnected') = (${table.sealedKey} is null)`),
    check('kelpie_connection_last_four_check', sql`(${table.sealedKey} is null) = (${table.keyLastFour} is null)`),
    check('kelpie_connection_last_four_length_check', sql.raw(`key_last_four is null or length(key_last_four) = ${KELPIE_KEY_LAST_FOUR_LENGTH}`)),
    check('kelpie_connection_kelpie_workspace_check', sql`(${table.kelpieWorkspaceId} is null) = (${table.kelpieWorkspaceName} is null)`),
  ],
)
