import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

import { workspace } from './workspaces.ts'

/**
 * The roles a workspace API key may hold (LIT-36). Owners do not hold keys:
 * owners manage them, and a key cannot manage keys.
 */
export const API_KEY_ROLES = ['editor', 'viewer'] as const

export type ApiKeyRole = (typeof API_KEY_ROLES)[number]

/** The characters of a key that lists show, so a person can tell keys apart. */
export const API_KEY_LAST_FOUR_LENGTH = 4

const oneOfApiKeyRoles = sql.raw(`role in (${API_KEY_ROLES.map((role) => `'${role}'`).join(', ')})`)

/**
 * Workspace API keys (LIT-36), stored by Better Auth's API key plugin, with
 * Lumen's own columns for the workspace role, the last four characters, and
 * the first use.
 *
 * The plugin calls its table `apikey` and its owner column `referenceId`.
 * `src/server/auth/apiKeyPlugin.ts` renames them to `workspaceApiKey` and
 * `workspaceId`, so every workspace-owned row carries a `workspace_id`
 * (AGENTS.md). The plugin's columns match its schema in 1.7.28
 * (`@better-auth/api-key/dist/index.mjs`, `apiKeySchema`). When the pinned
 * version changes, compare again before migrating.
 *
 * `key` holds the hash of the secret. The secret itself is never stored.
 * Revoking a key sets `enabled` to false and keeps the row.
 */
export const workspaceApiKey = pgTable(
  'workspace_api_key',
  {
    id: text().primaryKey(),
    configId: text().notNull().default('default'),
    name: text(),
    // The first few characters of the key, as the plugin stores them.
    start: text(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    // The workspace role the key acts with. Lumen's checks read this, not the plugin's permissions.
    // Nullable in the database because migration 0018 was applied before the service began
    // writing it. The service always writes it, and a row without a role reaches nothing.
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
    // Set once, by the first request that the key authenticates (LIT-36).
    firstUsedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // JSON text, as the plugin writes it: resource types and their allowed actions.
    permissions: text(),
    metadata: text(),
  },
  (table) => [
    uniqueIndex('workspace_api_key_key_idx').on(table.key),
    index('workspace_api_key_workspace_id_idx').on(table.workspaceId),
    check('workspace_api_key_role_check', oneOfApiKeyRoles),
    check('workspace_api_key_last_four_check', sql.raw(`length(last_four) = ${API_KEY_LAST_FOUR_LENGTH}`)),
  ],
)
