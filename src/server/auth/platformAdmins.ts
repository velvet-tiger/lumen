import { eq } from 'drizzle-orm'

import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { platformAdmin } from '../db/schema/index.ts'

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
