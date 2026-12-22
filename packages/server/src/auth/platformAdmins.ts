import { and, eq, isNull, ne, sql } from 'drizzle-orm'

import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { invitation, platformAdmin, user } from '../db/schema/index.ts'
import { isAllowedDomain, normaliseEmail } from './signInPolicy.ts'

/**
 * Platform admins (plan §3). Each function reads or writes, never both.
 *
 * A platform admin may create workspaces. It does not reach into any
 * workspace: content still needs a membership, which the scope checks.
 */

export async function isPlatformAdmin(db: Database, accountId: string): Promise<boolean> {
  const rows = await db
    .select({ accountId: platformAdmin.accountId })
    .from(platformAdmin)
    .where(eq(platformAdmin.accountId, accountId))
    .limit(1)

  return rows.length > 0
}

export type GrantPlatformAdminResult = { readonly kind: 'granted' } | { readonly kind: 'already_admin' }

/** Makes an account a platform admin. Safe to repeat: a second grant changes nothing and says so. */
export async function grantPlatformAdmin(db: DatabaseExecutor, accountId: string): Promise<GrantPlatformAdminResult> {
  const inserted = await db
    .insert(platformAdmin)
    .values({ accountId })
    .onConflictDoNothing({ target: platformAdmin.accountId })
    .returning({ accountId: platformAdmin.accountId })

  return inserted.length === 0 ? { kind: 'already_admin' } : { kind: 'granted' }
}

/**
 * Locks every platform admin row until the transaction ends. A change that
 * could leave no admin able to sign in takes this first, so two such changes
 * run one after the other and the second sees the first. Pass the
 * transaction that makes the change.
 */
export async function lockPlatformAdmins(tx: DatabaseExecutor): Promise<void> {
  await tx.select({ accountId: platformAdmin.accountId }).from(platformAdmin).for('update')
}

/**
 * How many platform admins other than `exceptAccountId` can still sign in:
 * their sign-in invitation exists and is not revoked, and their address is
 * in AUTH_ALLOWED_DOMAINS. An admin whose domain was removed counts for
 * nothing, because sign-in would refuse them. Read after
 * `lockPlatformAdmins`, in the same transaction, so the answer holds until
 * it commits.
 */
export async function countOtherAdminsWithAccess(
  tx: DatabaseExecutor,
  exceptAccountId: string,
  allowedDomains: readonly string[],
): Promise<number> {
  const rows = await tx
    .select({ email: user.email })
    .from(platformAdmin)
    .innerJoin(user, eq(user.id, platformAdmin.accountId))
    .innerJoin(invitation, sql`lower(trim(${invitation.email})) = lower(trim(${user.email}))`)
    .where(and(ne(platformAdmin.accountId, exceptAccountId), isNull(invitation.revokedAt)))

  // A handful of admins at most, so the domain rule is applied here, by the
  // same function sign-in uses.
  return rows.filter((row) => isAllowedDomain(normaliseEmail(row.email), allowedDomains)).length
}

/** True when the account is a platform admin. For use inside a transaction. */
export async function isPlatformAdminIn(tx: DatabaseExecutor, accountId: string): Promise<boolean> {
  const rows = await tx.select({ accountId: platformAdmin.accountId }).from(platformAdmin).where(eq(platformAdmin.accountId, accountId)).limit(1)

  return rows.length > 0
}

/**
 * True when the account is a platform admin, with its row locked for share
 * until the transaction ends. For a write only an admin may make: removing
 * the admin waits for the write, and a write after a removal sees it. Pass
 * the transaction that makes the change.
 */
export async function lockPlatformAdminForShare(tx: DatabaseExecutor, accountId: string): Promise<boolean> {
  const rows = await tx
    .select({ accountId: platformAdmin.accountId })
    .from(platformAdmin)
    .where(eq(platformAdmin.accountId, accountId))
    .for('share')

  return rows.length > 0
}
