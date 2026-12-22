import { z } from 'zod'

import type { AuditActor, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import { createInvitation, findInvitation } from './invitations.ts'
import { isAllowedDomain, normaliseEmail } from './signInPolicy.ts'

/**
 * Invites one address to sign in. `make invite` and a platform admin's
 * screens (`services/platformAdmin.ts`) both call it, each naming itself as
 * the actor and surface for the audit log.
 *
 * It refuses an address outside AUTH_ALLOWED_DOMAINS. Sign-in would refuse
 * that address anyway, so inviting it can only be a typo, and saying so now
 * beats a confusing refusal at sign-in.
 *
 * A new invitation and its audit entry commit together. Inviting again
 * changes nothing, so it records nothing.
 */

export type InviteOutcome =
  | { readonly kind: 'invited'; readonly email: string }
  | { readonly kind: 'already_invited'; readonly email: string }
  | { readonly kind: 'revoked'; readonly email: string }
  | { readonly kind: 'invalid_email'; readonly input: string }
  | { readonly kind: 'domain_not_allowed'; readonly email: string; readonly allowedDomains: readonly string[] }

const emailSchema = z.email()

export interface InviteAddressInput {
  readonly email: string
  readonly allowedDomains: readonly string[]
  /** Who is inviting. An account is also stored as the inviter. */
  readonly actor: AuditActor
  readonly surface: AuditSurface
}

export async function inviteAddress(db: Database, input: InviteAddressInput): Promise<InviteOutcome> {
  const email = normaliseEmail(input.email)

  if (!emailSchema.safeParse(email).success) {
    return { kind: 'invalid_email', input: input.email }
  }

  if (!isAllowedDomain(email, input.allowedDomains)) {
    return { kind: 'domain_not_allowed', email, allowedDomains: input.allowedDomains }
  }

  // Inviting again must not undo `make revoke`: that would restore the
  // person's old memberships. `make reinstate` is the only way back.
  const existing = await findInvitation(db, email)

  if (existing !== null && existing.revokedAt !== null) {
    return { kind: 'revoked', email }
  }

  return db.transaction(async (tx): Promise<InviteOutcome> => {
    const result = await createInvitation(tx, { email, invitedBy: input.actor.kind === 'account' ? input.actor.accountId : null })

    if (result.kind === 'already_invited') {
      return { kind: 'already_invited', email }
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'invitation.created',
      actor: input.actor,
      surface: input.surface,
      workspaceId: null,
      targetId: result.id,
      details: { email },
    })
    return { kind: 'invited', email }
  })
}

/** One line for the person running the command. */
export function describeInviteOutcome(outcome: InviteOutcome): string {
  switch (outcome.kind) {
    case 'invited':
      return `Invited ${outcome.email}. They can now sign in with Google.`
    case 'already_invited':
      return `${outcome.email} is already invited. Nothing changed.`
    case 'revoked':
      return `${outcome.email} had access revoked. Nothing changed. To let them back in, run \`make reinstate EMAIL=${outcome.email}\`.`
    case 'invalid_email':
      return `"${outcome.input}" is not an email address.`
    case 'domain_not_allowed':
      return `${outcome.email} is not in an allowed domain (${outcome.allowedDomains.join(', ')}). Sign-in would refuse it, so it was not invited. Check AUTH_ALLOWED_DOMAINS.`
  }
}
