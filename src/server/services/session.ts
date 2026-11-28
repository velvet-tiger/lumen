import { recheckSession } from '../auth/signInPolicy.ts'
import type { Logger } from '../logger.ts'

/**
 * What the signed-in person sees about themselves: their account and their
 * workspaces. It knows nothing about HTTP or cookies. `routes/requireSession.ts`
 * finds the account and applies the re-check, and `routes/session.ts` answers.
 *
 * Every authenticated request re-checks that the account is still invited and
 * still in an allowed domain. Sign-in alone would leave a revoked person
 * signed in until the session expired.
 *
 * The shape matches `sessionSchema` in `src/web/session/session.ts`.
 */

export interface SessionAccount {
  readonly name: string
  readonly email: string
}

export interface SessionWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
}

export interface SessionView {
  readonly account: SessionAccount
  readonly workspaces: readonly SessionWorkspace[]
}

/** The signed-in account, from whichever surface found it. */
export interface SignedInAccount {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface SessionAccessRules {
  readonly allowedDomains: readonly string[]
  readonly isInvited: (email: string) => Promise<boolean>
}

export type SessionAssessment =
  | { readonly kind: 'allowed' }
  | { readonly kind: 'revoked'; readonly reason: 'domain_not_allowed' | 'not_invited' }

/**
 * Describes the session of a signed-in account, given the workspaces it is a
 * member of (`WorkspaceService.listForAccount`). Pure.
 *
 * A Google profile can have an empty name. The UI needs something to show, and
 * the address identifies the person, so it stands in for the name.
 */
export function describeSession(account: SignedInAccount, workspaces: readonly SessionWorkspace[]): SessionView {
  const name = account.name.trim()

  return {
    account: { name: name.length === 0 ? account.email : name, email: account.email },
    workspaces: workspaces.map(({ id, slug, name: workspaceName }) => ({ id, slug, name: workspaceName })),
  }
}

/** Decides whether a live session may continue. Reads only; ending it is `endRevokedSessions`. */
export async function assessSession(account: SignedInAccount, rules: SessionAccessRules): Promise<SessionAssessment> {
  const recheck = recheckSession(account.email, rules.allowedDomains, await rules.isInvited(account.email))

  return recheck.allowed ? { kind: 'allowed' } : { kind: 'revoked', reason: recheck.reason }
}

/** Ends every session of an account that may no longer sign in, and says so in the log. */
export async function endRevokedSessions(
  account: SignedInAccount,
  reason: string,
  dependencies: { readonly revokeSessions: (accountId: string) => Promise<number>; readonly logger: Logger },
): Promise<void> {
  const ended = await dependencies.revokeSessions(account.id)

  // TODO(LIT-13): write this to the audit log, not just the log stream.
  dependencies.logger.warn('auth: sessions ended because access was withdrawn', {
    userId: account.id,
    email: account.email,
    reason,
    sessions: ended,
  })
}
