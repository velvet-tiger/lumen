import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

import { user } from './auth.ts'

/**
 * The roles a key may hold. A key's role is a ceiling: it never grants more
 * than the person's own role in a workspace (VEL-542, ADR-0015). Owners do not
 * hold a key role, and a key cannot manage keys.
 */
export const API_KEY_ROLES = ['editor', 'viewer'] as const

export type ApiKeyRole = (typeof API_KEY_ROLES)[number]

/** The characters of a key that lists show, so a person can tell keys apart. */
export const API_KEY_LAST_FOUR_LENGTH = 4

const oneOfApiKeyRoles = sql.raw(`role in (${API_KEY_ROLES.map((role) => `'${role}'`).join(', ')})`)

/**
 * A person's API keys (VEL-542, ADR-0015), stored by Better Auth's API key
 * plugin, with Lumen's own columns for the person, the key's role ceiling, the
 * last four characters, and the first use.
 *
 * The plugin calls its table `apikey` and its owner column `referenceId`.
 * `packages/server/src/auth/apiKeyPlugin.ts` renames them to `apiKey` and `accountId`.
 * The plugin's columns match its schema in 1.7.28
 * (`@better-auth/api-key/dist/index.mjs`, `apiKeySchema`). When the pinned
 * version changes, compare again before migrating.
 *
 * `key` holds the hash of the secret. The secret itself is never stored.
 * Revoking a key sets `enabled` to false and keeps the row.
 */
export const apiKeyTable = pgTable(
  'api_key',
  {
    id: text().primaryKey(),
    configId: text().notNull().default('default'),
    name: text(),
    // The first few characters of the key, as the plugin stores them.
    start: text(),
    // The person the key acts for. Null only for a key made before migration 0019,
    // which was made for a workspace and has no person. Such a key reaches nothing.
    accountId: text().references(() => user.id, { onDelete: 'cascade' }),
    // The ceiling on the key's rights. Nullable in the database because migration 0018
    // was applied before the service began writing it. The service always writes it,
    // and a row without a role reaches nothing.
    role: text(),
    // The last four characters of the key, shown in lists so a person can tell keys apart.
    // Nullable for the same reason as `role`; the service always writes it.
    lastFour: text(),
    prefix: text(),
    key: text().notNull(),
    refillInterval: integer(),
    refillAmount: integer(),
    lastRefillAt: timestamp({ withTimezone: true }),
    enabled: boolean().notNull().default(true),
    rateLimitEnabled: boolean().notNull().default(true),
    rateLimitTimeWindow: integer(),
    rateLimitMax: integer(),
    requestCount: integer().notNull().default(0),
    remaining: integer(),
    lastRequest: timestamp({ withTimezone: true }),
    // Set once, by the first request that the key authenticates (VEL-542).
    firstUsedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // JSON text, as the plugin writes it: resource types and their allowed actions.
    permissions: text(),
    metadata: text(),
  },
  (table) => [
    uniqueIndex('api_key_key_idx').on(table.key),
    index('api_key_account_id_idx').on(table.accountId),
    check('api_key_role_check', oneOfApiKeyRoles),
    check('api_key_last_four_check', sql.raw(`length(last_four) = ${API_KEY_LAST_FOUR_LENGTH}`)),
  ],
)
