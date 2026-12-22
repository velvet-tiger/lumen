import { asc, eq, isNull, sql } from 'drizzle-orm'

import type { Database } from './connection.ts'
import { invitation, platformAdmin, user } from './schema/index.ts'

/**
 * Reads of platform accounts and sign-in invitations, for a platform admin's
 * screens only (ADR-0005). The caller checks the admin first. Nothing here
 * reads workspace content, and nothing here writes.
 */

/** An invitation and an account for the same address, ignoring case and surrounding spaces, like `normaliseEmail`. */
const sameAddress = sql`lower(trim(${invitation.email})) = lower(trim(${user.email}))`

export interface AccountRow {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly createdAt: Date
  readonly platformAdmin: boolean
  /** Null when the address has no sign-in invitation at all, for example one deleted by hand. */
  readonly invitation: { readonly id: string; readonly revokedAt: Date | null } | null
}

/** Every account, by address, with its platform admin flag and its sign-in invitation. */
export async function listAccountsForAdministration(db: Database): Promise<readonly AccountRow[]> {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt,
      adminAccountId: platformAdmin.accountId,
      invitationId: invitation.id,
      revokedAt: invitation.revokedAt,
    })
    .from(user)
    .leftJoin(platformAdmin, eq(platformAdmin.accountId, user.id))
    // Both are stored normalised, but compared the way `normaliseEmail` does,
    // so an address written another way still finds its invitation.
    .leftJoin(invitation, sameAddress)
    .orderBy(asc(user.email))

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.createdAt,
    platformAdmin: row.adminAccountId !== null,
    invitation: row.invitationId === null ? null : { id: row.invitationId, revokedAt: row.revokedAt },
  }))
}

export interface UnusedSignInInvitationRow {
  readonly id: string
  readonly email: string
  readonly createdAt: Date
  readonly revokedAt: Date | null
}

/** Sign-in invitations for addresses that have no account yet: invited, but never signed in. By address. */
export async function listUnusedSignInInvitations(db: Database): Promise<readonly UnusedSignInInvitationRow[]> {
  return db
    .select({ id: invitation.id, email: invitation.email, createdAt: invitation.createdAt, revokedAt: invitation.revokedAt })
    .from(invitation)
    .leftJoin(user, sameAddress)
    .where(isNull(user.id))
    .orderBy(asc(invitation.email))
}

/** One account by id, or null. */
export async function findAccountForAdministration(
  db: Database,
  accountId: string,
): Promise<{ readonly id: string; readonly email: string } | null> {
  const [row] = await db.select({ id: user.id, email: user.email }).from(user).where(eq(user.id, accountId)).limit(1)

  return row ?? null
}
