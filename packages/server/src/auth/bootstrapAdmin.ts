import { eq } from 'drizzle-orm'
import { z } from 'zod'

import type { AuditActor, AuditEntry } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { auditEntry, platformAdmin, user } from '../db/schema/index.ts'
import type { PendingAdminGrant } from '../db/schema/index.ts'
import { createInvitation, lockInvitation, setPendingAdminGrant } from './invitations.ts'
import { grantPlatformAdmin } from './platformAdmins.ts'
import { isAllowedDomain, normaliseEmail } from './signInPolicy.ts'

/**
 * The first platform admin (VEL-652). A new Lumen lets nobody in, because
 * sign-in needs an invitation and only a platform admin can invite from the
 * screens. Two ways out, both resting on the invitation's pending admin grant:
 *
 * - `lumen bootstrap` invites an address and marks it. If the account already
 *   exists it grants platform admin at once.
 * - BOOTSTRAP_ADMIN_EMAIL lets that address sign in while no platform admin
 *   has ever been granted. The sign-in gate invites and marks it.
 *
 * The first sign-in after the mark grants platform admin and clears the mark,
 * in one transaction with its audit entry (ADR-0004).
 */

const VIA: Readonly<Record<PendingAdminGrant, 'bootstrap_command' | 'bootstrap_setting'>> = {
  command: 'bootstrap_command',
  setting: 'bootstrap_setting',
}

const emailSchema = z.email()

/**
 * Who marked the address. `lumen bootstrap` is an operator at the command line.
 * The setting acts at a sign-in that has no account yet, so the actor is the
 * address signing in.
 */
function markActor(grant: PendingAdminGrant, email: string): { readonly actor: AuditActor; readonly surface: 'cli' | 'ui' } {
  return grant === 'command' ? { actor: { kind: 'operator' }, surface: 'cli' } : { actor: { kind: 'anonymous', email }, surface: 'ui' }
}

/**
 * True when any account is, or ever was, a platform admin. The audit log is
 * append-only, so a grant stays counted after the admin is removed. That keeps
 * BOOTSTRAP_ADMIN_EMAIL from opening again on a Lumen that has lost its admins.
 */
export async function hasEverHadPlatformAdmin(db: DatabaseExecutor): Promise<boolean> {
  const admins = await db.select({ accountId: platformAdmin.accountId }).from(platformAdmin).limit(1)

  if (admins.length > 0) {
    return true
  }

  const grants = await db.select({ id: auditEntry.id }).from(auditEntry).where(eq(auditEntry.action, 'platform_admin.granted')).limit(1)

  return grants.length > 0
}

async function findAccountId(db: DatabaseExecutor, email: string): Promise<string | null> {
  const rows = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  return rows[0]?.id ?? null
}

/**
 * Creates the sign-in invitation if missing, with its audit entry. An existing
 * one is left alone, so a revocation is never cleared here.
 */
async function ensureInvitation(tx: DatabaseExecutor, email: string, grant: PendingAdminGrant): Promise<void> {
  const result = await createInvitation(tx, { email, invitedBy: null })

  if (result.kind === 'created') {
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'invitation.created',
      ...markActor(grant, email),
      workspaceId: null,
      targetId: result.id,
      details: { email },
    })
  }
}

function grantPendingEntry(invitationId: string, email: string, grant: PendingAdminGrant): AuditEntry {
  return {
    action: 'platform_admin.grant_pending',
    ...markActor(grant, email),
    workspaceId: null,
    targetId: invitationId,
    details: { email, via: VIA[grant] },
  }
}

export type BootstrapOutcome =
  | { readonly kind: 'granted'; readonly email: string }
  | { readonly kind: 'already_admin'; readonly email: string }
  | { readonly kind: 'pending'; readonly email: string }
  | { readonly kind: 'already_pending'; readonly email: string }
  | { readonly kind: 'revoked'; readonly email: string }
  | { readonly kind: 'invalid_email'; readonly input: string }
  | { readonly kind: 'domain_not_allowed'; readonly email: string; readonly allowedDomains: readonly string[] }

/**
 * `lumen bootstrap`: invites an address and makes it a platform admin, at once
 * if its account exists, or else at its first sign-in. Safe to repeat. It
 * refuses an address outside AUTH_ALLOWED_DOMAINS and one whose access was
 * revoked, as `lumen invite` does.
 */
export async function bootstrapPlatformAdmin(
  db: Database,
  input: { readonly email: string; readonly allowedDomains: readonly string[] },
): Promise<BootstrapOutcome> {
  const email = normaliseEmail(input.email)

  if (!emailSchema.safeParse(email).success) {
    return { kind: 'invalid_email', input: input.email }
  }

  if (!isAllowedDomain(email, input.allowedDomains)) {
    return { kind: 'domain_not_allowed', email, allowedDomains: input.allowedDomains }
  }

  return db.transaction(async (tx): Promise<BootstrapOutcome> => {
    await ensureInvitation(tx, email, 'command')
    const found = await lockInvitation(tx, email)

    if (found === null) {
      throw new Error(`bootstrap: the invitation for ${email} was not found after creating it`)
    }

    if (found.revokedAt !== null) {
      return { kind: 'revoked', email }
    }

    const accountId = await findAccountId(tx, email)

    if (accountId !== null) {
      // An old mark must not outlive the grant: if this account were deleted,
      // a new account at the address would otherwise become admin.
      if (found.pendingAdminGrant !== null) {
        await setPendingAdminGrant(tx, email, null)
      }

      const granted = await grantPlatformAdmin(tx, accountId)

      if (granted.kind === 'already_admin') {
        return { kind: 'already_admin', email }
      }

      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'platform_admin.granted',
        actor: { kind: 'operator' },
        surface: 'cli',
        workspaceId: null,
        targetId: accountId,
        details: { email },
      })
      return { kind: 'granted', email }
    }

    if (found.pendingAdminGrant === 'command') {
      return { kind: 'already_pending', email }
    }

    // A mark from the setting is withdrawn at sign-in if an admin exists by
    // then. The command always applies, so it replaces that mark.
    await setPendingAdminGrant(tx, email, 'command')
    await recordAuditEntry(drizzleAuditWriter(tx), grantPendingEntry(found.id, email, 'command'))
    return { kind: 'pending', email }
  })
}

/** One line for the person running the command. */
export function describeBootstrapOutcome(outcome: BootstrapOutcome): string {
  switch (outcome.kind) {
    case 'granted':
      return `${outcome.email} is now a platform admin. Open /admin to create workspaces.`
    case 'already_admin':
      return `${outcome.email} is already a platform admin. Nothing changed.`
    case 'pending':
      return `Invited ${outcome.email}. They become a platform admin when they first sign in with Google.`
    case 'already_pending':
      return `${outcome.email} already becomes a platform admin at their first sign-in. Nothing changed.`
    case 'revoked':
      return `${outcome.email} had access revoked. Nothing changed. To let them back in, run \`lumen reinstate ${outcome.email}\`.`
    case 'invalid_email':
      return `"${outcome.input}" is not an email address.`
    case 'domain_not_allowed':
      return `${outcome.email} is not in an allowed domain (${outcome.allowedDomains.join(', ')}). Sign-in would refuse it, so nothing changed. Check AUTH_ALLOWED_DOMAINS.`
  }
}

/** What BOOTSTRAP_ADMIN_EMAIL did at a sign-in. */
export type BootstrapOpening = 'opened' | 'already_open' | 'closed' | 'revoked'

/**
 * BOOTSTRAP_ADMIN_EMAIL, at the sign-in gate. While no platform admin has ever
 * been granted, invites the address and marks it to become one. Once any has,
 * it does nothing. A revoked address stays revoked.
 *
 * The caller has already matched the address against the setting and checked
 * that the sign-in passes every rule but the invitation.
 */
export async function openBootstrapInvitation(db: Database, email: string): Promise<BootstrapOpening> {
  const normalised = normaliseEmail(email)

  return db.transaction(async (tx): Promise<BootstrapOpening> => {
    if (await hasEverHadPlatformAdmin(tx)) {
      return 'closed'
    }

    await ensureInvitation(tx, normalised, 'setting')
    const found = await lockInvitation(tx, normalised)

    if (found === null) {
      throw new Error('bootstrap: the invitation for the bootstrap address was not found after creating it')
    }

    if (found.revokedAt !== null) {
      return 'revoked'
    }

    if (found.pendingAdminGrant !== null) {
      return 'already_open'
    }

    await setPendingAdminGrant(tx, normalised, 'setting')
    await recordAuditEntry(drizzleAuditWriter(tx), grantPendingEntry(found.id, normalised, 'setting'))
    return 'opened'
  })
}

/** What a sign-in did with a pending admin grant. */
export type PendingGrantResult = 'none' | 'granted' | 'already_admin' | 'withdrawn'

/**
 * Turns an invitation's pending admin grant into a platform admin, once, at a
 * sign-in. Clears the mark either way.
 *
 * A grant from BOOTSTRAP_ADMIN_EMAIL is withdrawn, not applied, if an admin
 * was granted since it was marked: the setting is only for a Lumen that has
 * never had one. A grant from `lumen bootstrap` always applies, as `lumen admin`
 * would.
 */
export async function applyPendingAdminGrant(db: Database, input: { readonly accountId: string; readonly email: string }): Promise<PendingGrantResult> {
  const email = normaliseEmail(input.email)

  return db.transaction(async (tx): Promise<PendingGrantResult> => {
    const found = await lockInvitation(tx, email)

    if (found === null || found.revokedAt !== null || found.pendingAdminGrant === null) {
      return 'none'
    }

    const grant = found.pendingAdminGrant
    await setPendingAdminGrant(tx, email, null)

    if (grant === 'setting' && (await hasEverHadPlatformAdmin(tx))) {
      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'platform_admin.grant_withdrawn',
        actor: { kind: 'account', accountId: input.accountId, email },
        surface: 'ui',
        workspaceId: null,
        targetId: found.id,
        details: { email, via: VIA[grant] },
      })
      return 'withdrawn'
    }

    const granted = await grantPlatformAdmin(tx, input.accountId)

    if (granted.kind === 'already_admin') {
      return 'already_admin'
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'platform_admin.granted',
      // The grant happens at this account's own sign-in. The
      // `platform_admin.grant_pending` entry before it names who decided it.
      actor: { kind: 'account', accountId: input.accountId, email },
      surface: 'ui',
      workspaceId: null,
      targetId: input.accountId,
      details: { email },
    })
    return 'granted'
  })
}
