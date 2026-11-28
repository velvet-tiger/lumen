import { eq } from 'drizzle-orm'

import type { Database } from '../db/connection.ts'
import { user } from '../db/schema/index.ts'
import { grantPlatformAdmin } from './platformAdmins.ts'
import { normaliseEmail } from './signInPolicy.ts'

/**
 * Makes an existing account a platform admin, for `make admin` until the
 * admin screens (LIT-16) exist. The account must exist, so the person signs
 * in once first. Safe to repeat.
 */

export type MakeAdminOutcome =
  | { readonly kind: 'granted'; readonly email: string }
  | { readonly kind: 'already_admin'; readonly email: string }
  | { readonly kind: 'no_account'; readonly email: string }

export async function makePlatformAdmin(db: Database, input: { readonly email: string }): Promise<MakeAdminOutcome> {
  const email = normaliseEmail(input.email)
  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  if (account === undefined) {
    return { kind: 'no_account', email }
  }

  const result = await grantPlatformAdmin(db, account.id)

  return { kind: result.kind, email }
}

/** One line for the person running the command. */
export function describeMakeAdminOutcome(outcome: MakeAdminOutcome): string {
  switch (outcome.kind) {
    case 'granted':
      return `${outcome.email} is now a platform admin. That alone gives no access to a workspace: use \`make member\` for that.`
    case 'already_admin':
      return `${outcome.email} is already a platform admin. Nothing changed.`
    case 'no_account':
      return `No account for ${outcome.email}. Invite the address with \`make invite\`, and have them sign in once, first.`
  }
}
