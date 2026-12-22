import { eq } from 'drizzle-orm'

import type { AuditActor, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { user } from '../db/schema/index.ts'
import { findInvitation, reinstateInvitation, revokeInvitation } from './invitations.ts'
import { countOtherAdminsWithAccess, isPlatformAdminIn, lockPlatformAdmins } from './platformAdmins.ts'
import { revokeAccountSessions } from './sessions.ts'
import { normaliseEmail } from './signInPolicy.ts'

/**
 * Taking a person's access away, and giving it back. `lumen revoke`, `lumen
 * reinstate` and a platform admin's screens (`services/platformAdmin.ts`)
 * call these, each naming itself as the actor and surface for the audit log.
 *
 * Revoking marks the sign-in invitation revoked and ends every session. The
 * person's workspace memberships stay, so reinstating restores exactly what
 * they had. Nothing else restores it: inviting the address again, to sign-in
 * or to a workspace, is refused while it is revoked. Both are safe to repeat.
 *
 * Each runs in one transaction with its audit entry. A repeat that changes
 * nothing records nothing.
 */

export type RevokeOutcome =
  | { readonly kind: 'revoked'; readonly email: string; readonly sessionsEnded: number }
  | { readonly kind: 'already_revoked'; readonly email: string; readonly sessionsEnded: number }
  | { readonly kind: 'not_invited'; readonly email: string }
  /** The address is the last platform admin who can sign in. Revoking it would leave nobody to reinstate anyone. */
  | { readonly kind: 'last_platform_admin'; readonly email: string }

export type ReinstateOutcome =
  | { readonly kind: 'reinstated'; readonly email: string }
  | { readonly kind: 'not_revoked'; readonly email: string }
  | { readonly kind: 'not_invited'; readonly email: string }

/** Who is acting, for the audit log. */
export interface AccessChangeActor {
  readonly actor: AuditActor
  readonly surface: AuditSurface
}

async function findAccountId(db: DatabaseExecutor, email: string): Promise<string | null> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  return row?.id ?? null
}

export async function revokeAccess(
  db: Database,
  input: AccessChangeActor & {
    readonly email: string
    readonly now: Date
    /** AUTH_ALLOWED_DOMAINS: an admin outside them cannot sign in, so does not count as another admin. */
    readonly allowedDomains: readonly string[]
  },
): Promise<RevokeOutcome> {
  const email = normaliseEmail(input.email)

  const existing = await findInvitation(db, email)

  if (existing === null) {
    return { kind: 'not_invited', email }
  }

  return db.transaction(async (tx): Promise<RevokeOutcome> => {
    const accountId = await findAccountId(tx, email)

    if (existing.revokedAt === null && accountId !== null && (await isPlatformAdminIn(tx, accountId))) {
      // Two admins revoking each other at once would otherwise both pass.
      await lockPlatformAdmins(tx)

      if ((await countOtherAdminsWithAccess(tx, accountId, input.allowedDomains)) === 0) {
        return { kind: 'last_platform_admin', email }
      }
    }

    const revoked = await revokeInvitation(tx, email, input.now)
    // Ended on every run, so a repeat also ends a session that slipped in.
    const sessionsEnded = accountId === null ? 0 : await revokeAccountSessions(tx, accountId)
    const writer = drizzleAuditWriter(tx)

    if (revoked) {
      await recordAuditEntry(writer, {
        action: 'invitation.revoked',
        actor: input.actor,
        surface: input.surface,
        workspaceId: null,
        targetId: existing.id,
        details: { email, sessionsEnded },
      })
    } else if (accountId !== null && sessionsEnded > 0) {
      await recordAuditEntry(writer, {
        action: 'auth.sessions_ended',
        actor: input.actor,
        surface: input.surface,
        workspaceId: null,
        targetId: accountId,
        details: { reason: 'access_revoked', sessions: sessionsEnded },
      })
    }

    return { kind: revoked ? 'revoked' : 'already_revoked', email, sessionsEnded }
  })
}

export async function reinstateAccess(db: Database, input: AccessChangeActor & { readonly email: string }): Promise<ReinstateOutcome> {
  const email = normaliseEmail(input.email)

  const existing = await findInvitation(db, email)

  if (existing === null) {
    return { kind: 'not_invited', email }
  }

  return db.transaction(async (tx): Promise<ReinstateOutcome> => {
    if (!(await reinstateInvitation(tx, email))) {
      return { kind: 'not_revoked', email }
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'invitation.reinstated',
      actor: input.actor,
      surface: input.surface,
      workspaceId: null,
      targetId: existing.id,
      details: { email },
    })
    return { kind: 'reinstated', email }
  })
}

/** One line for the person running `lumen revoke`. */
export function describeRevokeOutcome(outcome: RevokeOutcome): string {
  switch (outcome.kind) {
    case 'revoked':
      return `Revoked ${outcome.email}. Ended ${outcome.sessionsEnded} session(s). They cannot sign in until \`lumen reinstate\`.`
    case 'already_revoked':
      return `${outcome.email} was already revoked. Ended ${outcome.sessionsEnded} session(s).`
    case 'not_invited':
      return `${outcome.email} has no invitation, so cannot sign in. Nothing changed.`
    case 'last_platform_admin':
      return `${outcome.email} is the last platform admin who can sign in. Nothing changed. Make someone else a platform admin first (\`lumen admin\`).`
  }
}

/** One line for the person running `lumen reinstate`. */
export function describeReinstateOutcome(outcome: ReinstateOutcome): string {
  switch (outcome.kind) {
    case 'reinstated':
      return `Reinstated ${outcome.email}. They can sign in again, with the workspace roles they had.`
    case 'not_revoked':
      return `${outcome.email} is not revoked. Nothing changed.`
    case 'not_invited':
      return `${outcome.email} has no invitation. Use \`lumen invite\` instead.`
  }
}
