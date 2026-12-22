import { sql } from 'drizzle-orm'
import { boolean, check, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/**
 * Why an invitation will make its address a platform admin at the next
 * sign-in: `lumen bootstrap` (`command`) or BOOTSTRAP_ADMIN_EMAIL (`setting`).
 */
export const PENDING_ADMIN_GRANTS = ['command', 'setting'] as const

export type PendingAdminGrant = (typeof PENDING_ADMIN_GRANTS)[number]

/**
 * Sign-in tables.
 *
 * `user`, `session`, `account` and `verification` belong to Better Auth. Their
 * columns match what better-auth 1.7.28 expects for a Google-only setup, taken
 * from the Drizzle schema its adapter generates. The adapter checks them at
 * startup. When the pinned version changes, generate its schema again and
 * compare before migrating.
 *
 * Better Auth calls a login a "user". In Lumen's terms it is a platform
 * account, not a Person record.
 *
 * Timestamps carry a time zone, unlike the generated schema, so a session's
 * expiry means the same instant whatever zone the server runs in.
 */

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
}

export const user = pgTable('user', {
  id: text().primaryKey(),
  name: text().notNull(),
  // Better Auth lowercases email addresses before it writes them.
  email: text().notNull().unique(),
  emailVerified: boolean().default(false).notNull(),
  image: text(),
  ...timestamps,
})

export const session = pgTable(
  'session',
  {
    id: text().primaryKey(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    token: text().notNull().unique(),
    ipAddress: text(),
    userAgent: text(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // The organization plugin requires this column and writes it when a
    // person accepts a workspace invitation. Lumen ignores it: the workspace
    // is always named in the URL, so a session has no "active" workspace.
    activeOrganizationId: text(),
    ...timestamps,
  },
  (table) => [index('session_user_id_idx').on(table.userId)],
)

export const account = pgTable(
  'account',
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    // Part of Better Auth's base schema. Always null here: email and password
    // sign-in is turned off.
    password: text(),
    ...timestamps,
  },
  (table) => [index('account_user_id_idx').on(table.userId)],
)

export const verification = pgTable(
  'verification',
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
)

/**
 * Lumen's own table: who may sign in. Sign-up is by invitation only (plan §3).
 *
 * One row per address. `lumen invite`, a platform admin's screens and a
 * workspace invitation add rows. A sign-in is refused unless its address has
 * a row here that is not revoked. Revoke with `lumen revoke` or the admin
 * screens, not by deleting the row.
 */
export const invitation = pgTable('invitation', {
  id: text().primaryKey(),
  // Stored lowercase and trimmed. The code normalises before every read and write.
  email: text().notNull().unique(),
  // The account that sent the invitation. Null for invitations made from the
  // command line, which has no signed-in account.
  invitedBy: text().references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  // Set when the invited address first signs in and its account is created.
  acceptedAt: timestamp({ withTimezone: true }),
  // Set by revoking access (`lumen revoke` or the admin screens). A revoked
  // address may not sign in, and nothing but reinstating clears it: inviting the address again, to sign-in or to
  // a workspace, is refused. Keeping the row, rather than deleting it, is what
  // stops a new invitation quietly restoring the person's old memberships.
  revokedAt: timestamp({ withTimezone: true }),
  // Set when this address is to become a platform admin at its next sign-in
  // (VEL-652): `command` by `lumen bootstrap`, `setting` by BOOTSTRAP_ADMIN_EMAIL.
  // The sign-in that grants it clears it, so it applies once.
  pendingAdminGrant: text({ enum: PENDING_ADMIN_GRANTS }),
}, (table) => [check('invitation_pending_admin_grant_check', sql`${table.pendingAdminGrant} in ('command', 'setting')`)])
