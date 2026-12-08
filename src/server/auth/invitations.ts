import { randomUUID } from 'node:crypto'

import { and, eq, isNotNull, isNull } from 'drizzle-orm'

import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { invitation } from '../db/schema/index.ts'
import type { PendingAdminGrant } from '../db/schema/index.ts'
import { normaliseEmail } from './signInPolicy.ts'

/**
 * Reads and writes invitations. Each function either reads or writes, never
 * both, and normalises the address first, so callers can pass it as typed.
 */

export interface Invitation {
  readonly id: string
  readonly email: string
  readonly invitedBy: string | null
  readonly createdAt: Date
  readonly acceptedAt: Date | null
  /** Set by revoking access, from the command line or the admin screens. A revoked invitation counts as no invitation. */
  readonly revokedAt: Date | null
  /** Set when the address becomes a platform admin at its next sign-in (VEL-652). */
  readonly pendingAdminGrant: PendingAdminGrant | null
}

/** What sign-in needs from invitations. createAuth takes one, so tests can pass a fake. */
export interface InvitationLookup {
  /** True when the address has an invitation, accepted or not, that is not revoked. */
  readonly isInvited: (email: string) => Promise<boolean>
  /** Records the first sign-in. Does nothing if already recorded or if there is no invitation. */
  readonly markAccepted: (email: string, acceptedAt: Date) => Promise<void>
}

export async function findInvitation(db: DatabaseExecutor, email: string): Promise<Invitation | null> {
  const rows = await db.select().from(invitation).where(eq(invitation.email, normaliseEmail(email))).limit(1)

  return rows[0] ?? null
}

/** Reads an invitation and locks its row until the transaction ends. Pass the transaction that changes it. */
export async function lockInvitation(tx: DatabaseExecutor, email: string): Promise<Invitation | null> {
  const rows = await tx.select().from(invitation).where(eq(invitation.email, normaliseEmail(email))).for('update').limit(1)

  return rows[0] ?? null
}

/** Sets or clears the pending admin grant on an invitation that is not revoked. Resolves true when a row changed. */
export async function setPendingAdminGrant(tx: DatabaseExecutor, email: string, grant: PendingAdminGrant | null): Promise<boolean> {
  const updated = await tx
    .update(invitation)
    .set({ pendingAdminGrant: grant })
    .where(and(eq(invitation.email, normaliseEmail(email)), isNull(invitation.revokedAt)))
    .returning({ id: invitation.id })

  return updated.length > 0
}

/**
 * Sets `accepted_at` once. The `accepted_at is null` condition makes a repeat
 * call a no-op, so the first sign-in's time is kept.
 */
export async function markInvitationAccepted(db: Database, email: string, acceptedAt: Date): Promise<void> {
  await db
    .update(invitation)
    .set({ acceptedAt })
    .where(and(eq(invitation.email, normaliseEmail(email)), isNull(invitation.acceptedAt)))
}

export type CreateInvitationResult = { readonly kind: 'created'; readonly id: string } | { readonly kind: 'already_invited' }

/**
 * Adds an invitation. Safe to repeat: inviting an address that already has one
 * changes nothing and says so. It never touches an existing row, so it never
 * clears a revocation. Callers that must refuse a revoked address check with
 * `findInvitation` first. Pass a transaction to record it in the audit log
 * with the same commit.
 */
export async function createInvitation(
  db: DatabaseExecutor,
  input: { readonly email: string; readonly invitedBy: string | null },
): Promise<CreateInvitationResult> {
  const inserted = await db
    .insert(invitation)
    .values({ id: randomUUID(), email: normaliseEmail(input.email), invitedBy: input.invitedBy })
    .onConflictDoNothing({ target: invitation.email })
    .returning({ id: invitation.id })

  const [created] = inserted

  return created === undefined ? { kind: 'already_invited' } : { kind: 'created', id: created.id }
}

/** True when this invitation lets its address sign in. */
export function invitationAdmits(found: Invitation | null): boolean {
  return found !== null && found.revokedAt === null
}

/**
 * Marks an invitation revoked, once, and clears any pending admin grant. Resolves true when this call revoked it,
 * false when it was already revoked or there is none.
 */
export async function revokeInvitation(db: DatabaseExecutor, email: string, revokedAt: Date): Promise<boolean> {
  const updated = await db
    .update(invitation)
    // A pending admin grant ends with the access (VEL-652). Reinstating does
    // not bring it back, so a revoked person never returns as an admin.
    .set({ revokedAt, pendingAdminGrant: null })
    .where(and(eq(invitation.email, normaliseEmail(email)), isNull(invitation.revokedAt)))
    .returning({ id: invitation.id })

  return updated.length > 0
}

/** Clears a revocation. Resolves true when this call cleared one. */
export async function reinstateInvitation(db: DatabaseExecutor, email: string): Promise<boolean> {
  const updated = await db
    .update(invitation)
    .set({ revokedAt: null })
    .where(and(eq(invitation.email, normaliseEmail(email)), isNotNull(invitation.revokedAt)))
    .returning({ id: invitation.id })

  return updated.length > 0
}

/**
 * Deletes an invitation that was never used, never revoked, and was sent by
 * `invitedBy`. Resolves with the id of the one it deleted, or null when it
 * deleted none. A used or revoked invitation is kept, because it records what
 * happened. One someone else sent, such as a platform admin or the command
 * line, is theirs to take back, so it is kept too.
 */
export async function deleteUnusedInvitation(db: DatabaseExecutor, email: string, invitedBy: string): Promise<string | null> {
  const deleted = await db
    .delete(invitation)
    .where(
      and(
        eq(invitation.email, normaliseEmail(email)),
        eq(invitation.invitedBy, invitedBy),
        isNull(invitation.acceptedAt),
        isNull(invitation.revokedAt),
      ),
    )
    .returning({ id: invitation.id })

  return deleted[0]?.id ?? null
}

/** The database-backed lookup the server uses. */
export function createInvitationLookup(db: Database): InvitationLookup {
  return {
    isInvited: async (email) => invitationAdmits(await findInvitation(db, email)),
    markAccepted: (email, acceptedAt) => markInvitationAccepted(db, email, acceptedAt),
  }
}
