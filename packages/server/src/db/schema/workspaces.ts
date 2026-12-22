import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core'

import { user } from './auth.ts'

/**
 * Workspace tables (plan §3).
 *
 * `workspace`, `workspace_member` and `workspace_invitation` belong to Better
 * Auth 1.7.28's organization plugin. It calls them organization, member and
 * invitation. `packages/server/src/auth/createAuth.ts` renames the models, and renames
 * the plugin's `organizationId` field to `workspaceId`, so every
 * workspace-owned table carries a `workspace_id` column. The columns match the
 * plugin's schema in 1.7.28 (`plugins/organization/organization.mjs`), with
 * teams and dynamic access control off. When the pinned version changes,
 * compare again before migrating.
 *
 * Timestamps carry a time zone, like the sign-in tables.
 */

/**
 * The only workspace roles. Lumen's guard against a role the plugin would
 * accept: 1.7.28 still accepts its default roles "admin" and "member", and
 * comma-separated multi-role values, alongside Lumen's custom ones (ADR-0003).
 * The CHECK constraints below refuse anything else at the database.
 */
export const WORKSPACE_ROLES = ['owner', 'editor', 'viewer'] as const

const roleIsOneOfLumens = (column: string) =>
  sql.raw(`${column} in (${WORKSPACE_ROLES.map((role) => `'${role}'`).join(', ')})`)

/**
 * A slug appears in URLs: /v1/workspaces/:slug. Lower-case letters, digits
 * and single hyphens, the same rule as `packages/web/src/session/session.ts`.
 */
export const WORKSPACE_SLUG_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*$'

export const workspace = pgTable(
  'workspace',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    slug: text().notNull().unique(),
    // Part of the plugin's schema. Lumen does not use it yet.
    logo: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // Part of the plugin's schema. Lumen does not use it yet.
    metadata: text(),
  },
  () => [check('workspace_slug_check', sql.raw(`slug ~ '${WORKSPACE_SLUG_PATTERN}'`))],
)

export const workspaceMember = pgTable(
  'workspace_member',
  {
    id: text().primaryKey(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('workspace_member_workspace_id_idx').on(table.workspaceId),
    index('workspace_member_user_id_idx').on(table.userId),
    // The plugin checks for an existing membership before it adds one, but
    // two requests at once could both pass that check.
    unique('workspace_member_workspace_id_user_id_unique').on(table.workspaceId, table.userId),
    check('workspace_member_role_check', roleIsOneOfLumens('role')),
  ],
)

/** The invitation statuses the plugin writes in 1.7.28 (`plugins/organization/schema.mjs`). */
export const WORKSPACE_INVITATION_STATUSES = ['pending', 'accepted', 'rejected', 'canceled'] as const

export const workspaceInvitation = pgTable(
  'workspace_invitation',
  {
    id: text().primaryKey(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    // Lowercased by the plugin before it writes.
    email: text().notNull(),
    // Optional in the plugin's schema. Lumen always sets one, so it is required here.
    role: text().notNull(),
    status: text().default('pending').notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // Required in the plugin's schema, but nullable here so deleting the
    // inviter's account keeps the invitation. The plugin reads it only in
    // get-invitation, one of its closed HTTP paths; accepting and cancelling
    // never read it (checked in 1.7.28, routes/crud-invites.mjs).
    inviterId: text().references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('workspace_invitation_workspace_id_idx').on(table.workspaceId),
    index('workspace_invitation_email_idx').on(table.email),
    // One pending invitation per address per workspace. The plugin checks
    // first, but two requests at once could both pass the check. An expired
    // invitation stays "pending" in the plugin, so the service cancels it
    // before inviting the address again.
    uniqueIndex('workspace_invitation_pending_unique')
      .on(table.workspaceId, table.email)
      .where(sql`status = 'pending'`),
    check('workspace_invitation_role_check', roleIsOneOfLumens('role')),
    check(
      'workspace_invitation_status_check',
      sql.raw(`status in (${WORKSPACE_INVITATION_STATUSES.map((status) => `'${status}'`).join(', ')})`),
    ),
  ],
)

/**
 * Lumen's own table: platform admins (plan §3). One row per admin account.
 * A platform admin may create workspaces. Being one gives no access to a
 * workspace's content: that still needs a membership.
 */
export const platformAdmin = pgTable('platform_admin', {
  accountId: text()
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})
