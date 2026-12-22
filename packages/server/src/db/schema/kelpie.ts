import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

import { workspace } from './workspaces.ts'

/**
 * A workspace's connection to Kelpie Cloud (VEL-556, plan §8, ADR-0024). One
 * row per workspace, so a workspace has at most one connection.
 *
 * `sealed_key` holds the Kelpie workspace key, encrypted under
 * SECRET_ENCRYPTION_KEY (`packages/server/src/crypto/secretCipher.ts`). It is null
 * while the connection is disconnected, and so are the last four characters.
 * The address is kept on a disconnect, so reconnecting needs only the key.
 *
 * `status` is what the last check found. `last_failure` holds the code of the
 * last failed check, never a message or the key.
 *
 * The webhook columns (VEL-562, ADR-0028) hold the webhook Lumen registered in
 * Kelpie, so Kelpie tells Lumen when an item changes. `webhook_status` is
 * `registered` while Lumen holds a webhook's id and its signing secret, sealed
 * like the key. It is `failing` when the last registration failed, with the
 * failure's code in `webhook_last_failure`, and `none` before any registration
 * and after a disconnect.
 */

export const KELPIE_CONNECTION_STATUSES = ['working', 'failing', 'disconnected'] as const

export type KelpieConnectionStatus = (typeof KELPIE_CONNECTION_STATUSES)[number]

/** The characters of the workspace key that the connection shows, so an owner can tell keys apart. */
export const KELPIE_KEY_LAST_FOUR_LENGTH = 4

/**
 * `registering` is a claim: one check holds it while it talks to Kelpie, so
 * two checks never register at once (ADR-0028). A claim older than a few
 * minutes is taken over, so a crashed check does not hold it for ever.
 */
export const KELPIE_WEBHOOK_STATUSES = ['registered', 'registering', 'failing', 'none'] as const

export type KelpieWebhookStatus = (typeof KELPIE_WEBHOOK_STATUSES)[number]

const oneOfWebhookStatuses = sql.raw(`webhook_status in (${KELPIE_WEBHOOK_STATUSES.map((status) => `'${status}'`).join(', ')})`)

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
    kelpieWebhookId: text(),
    sealedWebhookSecret: text(),
    webhookStatus: text().$type<KelpieWebhookStatus>().default('none').notNull(),
    webhookLastFailure: text(),
    webhookClaimedAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('kelpie_connection_status_check', oneOfStatuses),
    // A key is held exactly when the connection is not disconnected, and its last four go with it.
    check('kelpie_connection_key_check', sql`(${table.status} = 'disconnected') = (${table.sealedKey} is null)`),
    check('kelpie_connection_last_four_check', sql`(${table.sealedKey} is null) = (${table.keyLastFour} is null)`),
    check('kelpie_connection_last_four_length_check', sql.raw(`key_last_four is null or length(key_last_four) = ${KELPIE_KEY_LAST_FOUR_LENGTH}`)),
    check('kelpie_connection_kelpie_workspace_check', sql`(${table.kelpieWorkspaceId} is null) = (${table.kelpieWorkspaceName} is null)`),
    check('kelpie_connection_webhook_status_check', oneOfWebhookStatuses),
    // A registered webhook has both its id and its sealed secret, and nothing else has either.
    check('kelpie_connection_webhook_secret_check', sql`(${table.webhookStatus} = 'registered') = (${table.sealedWebhookSecret} is not null)`),
    check('kelpie_connection_webhook_id_check', sql`(${table.webhookStatus} = 'registered') = (${table.kelpieWebhookId} is not null)`),
    check('kelpie_connection_webhook_failure_check', sql`(${table.webhookStatus} = 'failing') = (${table.webhookLastFailure} is not null)`),
    // A claim carries the time it was taken, and nothing else does.
    check('kelpie_connection_webhook_claim_check', sql`(${table.webhookStatus} = 'registering') = (${table.webhookClaimedAt} is not null)`),
    // A disconnected workspace holds no webhook state: a disconnect removes it.
    check('kelpie_connection_webhook_connected_check', sql`${table.status} <> 'disconnected' or ${table.webhookStatus} = 'none'`),
  ],
)

/**
 * The Kelpie webhook deliveries a workspace has accepted (VEL-562, ADR-0028),
 * by the id inside each signed body. Kelpie sends a failed delivery again
 * with the same id, so a repeat finds its row and queues nothing. The row is
 * written in the same transaction as the refresh job it queues.
 *
 * Kelpie retries for about four minutes, and Lumen refuses a body older than
 * five, so a row is only needed for a few minutes. A job deletes rows older
 * than an hour.
 */
export const kelpieWebhookDelivery = pgTable(
  'kelpie_webhook_delivery',
  {
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    deliveryId: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'kelpie_webhook_delivery_pkey', columns: [table.workspaceId, table.deliveryId] }),
    // The purge job deletes by age.
    index('kelpie_webhook_delivery_received_at_idx').on(table.receivedAt),
    check('kelpie_webhook_delivery_id_check', sql`length(${table.deliveryId}) between 1 and 200`),
  ],
)
