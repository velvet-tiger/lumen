import { sql } from 'drizzle-orm'
import { check, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/**
 * The audit log (VEL-519): an append-only record of what matters for security
 * and compliance, kept for 7 years.
 *
 * It has no foreign keys on purpose. Deleting an account or a workspace must
 * never delete, or cascade into, the history of what it did. Ids and the
 * actor's address are copied in as they were at the time.
 *
 * Migration 0005 adds the triggers that make it append-only in the database:
 * no UPDATE, no TRUNCATE, and no DELETE of an entry younger than 7 years. It
 * also adds the triggers that record account creation and sign-in.
 *
 * Event types live in code (`packages/server/src/audit/events.ts`), so `action` has no
 * CHECK constraint and later phases add events without a migration.
 */

/**
 * Who acted. `operator` is someone at the command line, with no account.
 * `oauth_grant` is an MCP client acting through a person's approval (VEL-550,
 * ADR-0019); it replaced `oauth_client`, which nothing ever wrote.
 */
export const AUDIT_ACTOR_KINDS = ['account', 'api_key', 'oauth_grant', 'operator', 'anonymous'] as const

/** Where a change came from. `cli` is the `make` commands. */
export const AUDIT_SURFACES = ['ui', 'api', 'mcp', 'cli'] as const

const oneOf = (column: string, values: readonly string[]) =>
  sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(', ')})`)

export const auditEntry = pgTable(
  'audit_entry',
  {
    // The default serves the database triggers. Lumen's code passes its own UUID.
    id: text()
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    occurredAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    action: text().notNull(),
    actorKind: text().notNull(),
    actorAccountId: text(),
    // An API key or OAuth client id, once those exist (L2).
    actorCredentialId: text(),
    // The actor's address at the time. Kept even after the account is gone.
    actorEmail: text(),
    surface: text().notNull(),
    // Null for platform-level events, such as a sign-in.
    workspaceId: text(),
    targetType: text(),
    targetId: text(),
    details: jsonb().notNull().default(sql`'{}'::jsonb`),
    ipAddress: text(),
  },
  (table) => [
    index('audit_entry_occurred_at_idx').on(table.occurredAt.desc()),
    index('audit_entry_workspace_id_occurred_at_idx').on(table.workspaceId, table.occurredAt.desc()),
    check('audit_entry_actor_kind_check', oneOf('actor_kind', AUDIT_ACTOR_KINDS)),
    check('audit_entry_surface_check', oneOf('surface', AUDIT_SURFACES)),
  ],
)
