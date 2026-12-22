import type { AuditEntry, AuditSurface } from '../audit/events.ts'
import { recheckSession } from '../auth/signInPolicy.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'

/**
 * What the signed-in person sees about themselves: their account and their
 * workspaces. It knows nothing about HTTP or cookies. `routes/requireSession.ts`
 * finds the account and applies the re-check, and `routes/session.ts` answers.
 *
 * Every authenticated request re-checks that the account is still invited and
 * still in an allowed domain. Sign-in alone would leave a revoked person
 * signed in until the session expired.
 *
 * The shape matches `sessionSchema` in `packages/web/src/session/session.ts`.
 */

export interface SessionAccount {
  readonly name: string
  readonly email: string
}

export interface SessionWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
  /** The person's role there, so the UI knows what to offer. The server still decides. */
  readonly role: WorkspaceRole
}

export interface SessionView {
  readonly account: SessionAccount
  readonly workspaces: readonly SessionWorkspace[]
  /**
   * True for a platform admin or a workspace owner, so the UI knows whether
   * to offer the audit log. Only a hint: `GET /v1/audit` decides.
   */
  readonly canViewAuditLog: boolean
  /** True for a platform admin, so the UI offers the admin screens. Only a hint: `/v1/admin` decides. */
  readonly platformAdmin: boolean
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
export function describeSession(
  account: SignedInAccount,
  workspaces: readonly SessionWorkspace[],
  permissions: { readonly canViewAuditLog: boolean; readonly platformAdmin: boolean },
): SessionView {
  const name = account.name.trim()

  return {
    account: { name: name.length === 0 ? account.email : name, email: account.email },
    workspaces: workspaces.map(({ id, slug, name: workspaceName, role }) => ({ id, slug, name: workspaceName, role })),
    canViewAuditLog: permissions.canViewAuditLog,
    platformAdmin: permissions.platformAdmin,
  }
}

/** Decides whether a live session may continue. Reads only; ending it is `endRevokedSessions`. */
export async function assessSession(account: SignedInAccount, rules: SessionAccessRules): Promise<SessionAssessment> {
  const recheck = recheckSession(account.email, rules.allowedDomains, await rules.isInvited(account.email))

  return recheck.allowed ? { kind: 'allowed' } : { kind: 'revoked', reason: recheck.reason }
}

export interface EndRevokedSessionsDependencies {
  readonly revokeSessions: (accountId: string, audit: (ended: number) => AuditEntry | null) => Promise<number>
  readonly logger: Logger
}

/**
 * The audit entry for sessions ended because access was withdrawn. The
 * account's own request found it out, so the account is the actor. Ending
 * none, because another request got there first, changed nothing and records
 * nothing.
 */
export function sessionsEndedEntry(
  account: SignedInAccount,
  reason: Extract<SessionAssessment, { readonly kind: 'revoked' }>['reason'],
  surface: AuditSurface,
  ended: number,
): AuditEntry | null {
  if (ended === 0) {
    return null
  }

  return {
    action: 'auth.sessions_ended',
    actor: { kind: 'account', accountId: account.id, email: account.email },
    surface,
    workspaceId: null,
    targetId: account.id,
    details: { reason, sessions: ended },
  }
}

/** Ends every session of an account that may no longer sign in, and records it. */
export async function endRevokedSessions(
  account: SignedInAccount,
  reason: Extract<SessionAssessment, { readonly kind: 'revoked' }>['reason'],
  surface: AuditSurface,
  dependencies: EndRevokedSessionsDependencies,
): Promise<void> {
  const ended = await dependencies.revokeSessions(account.id, (count) => sessionsEndedEntry(account, reason, surface, count))

  dependencies.logger.warn('auth: sessions ended because access was withdrawn', { userId: account.id, reason, sessions: ended })
}
