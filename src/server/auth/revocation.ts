import { eq } from 'drizzle-orm'

import type { Database } from '../db/connection.ts'
import { user } from '../db/schema/index.ts'
import { findInvitation, reinstateInvitation, revokeInvitation } from './invitations.ts'
import { revokeAccountSessions } from './sessions.ts'
import { normaliseEmail } from './signInPolicy.ts'

/**
 * Taking a person's access away, and giving it back, for `make revoke` and
 * `make reinstate` until the admin screens (LIT-16) exist.
 *
 * Revoking marks the sign-in invitation revoked and ends every session. The
 * person's workspace memberships stay, so reinstating restores exactly what
 * they had. Nothing else restores it: inviting the address again, to sign-in
 * or to a workspace, is refused while it is revoked. Both are safe to repeat.
 */

export type RevokeOutcome =
  | { readonly kind: 'revoked'; readonly email: string; readonly sessionsEnded: number }
  | { readonly kind: 'already_revoked'; readonly email: string; readonly sessionsEnded: number }
  | { readonly kind: 'not_invited'; readonly email: string }

export type ReinstateOutcome =
  | { readonly kind: 'reinstated'; readonly email: string }
  | { readonly kind: 'not_revoked'; readonly email: string }
  | { readonly kind: 'not_invited'; readonly email: string }

async function findAccountId(db: Database, email: string): Promise<string | null> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  return row?.id ?? null
}

export async function revokeAccess(db: Database, input: { readonly email: string; readonly now: Date }): Promise<RevokeOutcome> {
  const email = normaliseEmail(input.email)

  if ((await findInvitation(db, email)) === null) {
    return { kind: 'not_invited', email }
  }

  const revoked = await revokeInvitation(db, email, input.now)
  const accountId = await findAccountId(db, email)
  // Ended on every run, so a repeat also ends a session that slipped in.
  const sessionsEnded = accountId === null ? 0 : await revokeAccountSessions(db, accountId)

  return { kind: revoked ? 'revoked' : 'already_revoked', email, sessionsEnded }
}

export async function reinstateAccess(db: Database, input: { readonly email: string }): Promise<ReinstateOutcome> {
  const email = normaliseEmail(input.email)

  if ((await findInvitation(db, email)) === null) {
    return { kind: 'not_invited', email }
  }

  return { kind: (await reinstateInvitation(db, email)) ? 'reinstated' : 'not_revoked', email }
}

/** One line for the person running `make revoke`. */
export function describeRevokeOutcome(outcome: RevokeOutcome): string {
  switch (outcome.kind) {
    case 'revoked':
      return `Revoked ${outcome.email}. Ended ${outcome.sessionsEnded} session(s). They cannot sign in until \`make reinstate\`.`
    case 'already_revoked':
      return `${outcome.email} was already revoked. Ended ${outcome.sessionsEnded} session(s).`
    case 'not_invited':
      return `${outcome.email} has no invitation, so cannot sign in. Nothing changed.`
  }
}

/** One line for the person running `make reinstate`. */
export function describeReinstateOutcome(outcome: ReinstateOutcome): string {
  switch (outcome.kind) {
    case 'reinstated':
      return `Reinstated ${outcome.email}. They can sign in again, with the workspace roles they had.`
    case 'not_revoked':
      return `${outcome.email} is not revoked. Nothing changed.`
    case 'not_invited':
      return `${outcome.email} has no invitation. Use \`make invite\` instead.`
  }
}
