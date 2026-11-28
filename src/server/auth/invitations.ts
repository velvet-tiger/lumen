import { randomUUID } from 'node:crypto'

import { and, eq, isNull } from 'drizzle-orm'

import type { Database } from '../db/connection.ts'
import { invitation } from '../db/schema/index.ts'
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
}

/** What sign-in needs from invitations. createAuth takes one, so tests can pass a fake. */
export interface InvitationLookup {
  /** True when the address has an invitation, accepted or not. */
  readonly isInvited: (email: string) => Promise<boolean>
  /** Records the first sign-in. Does nothing if already recorded or if there is no invitation. */
  readonly markAccepted: (email: string, acceptedAt: Date) => Promise<void>
}

export async function findInvitation(db: Database, email: string): Promise<Invitation | null> {
  const rows = await db.select().from(invitation).where(eq(invitation.email, normaliseEmail(email))).limit(1)

  return rows[0] ?? null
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

export type CreateInvitationResult = { readonly kind: 'created' } | { readonly kind: 'already_invited' }

/**
 * Adds an invitation. Safe to repeat: inviting an address that already has one
 * changes nothing and says so.
 */
export async function createInvitation(
  db: Database,
  input: { readonly email: string; readonly invitedBy: string | null },
): Promise<CreateInvitationResult> {
  const inserted = await db
    .insert(invitation)
    .values({ id: randomUUID(), email: normaliseEmail(input.email), invitedBy: input.invitedBy })
    .onConflictDoNothing({ target: invitation.email })
    .returning({ id: invitation.id })

  return inserted.length === 0 ? { kind: 'already_invited' } : { kind: 'created' }
}

/** The database-backed lookup the server uses. */
export function createInvitationLookup(db: Database): InvitationLookup {
  return {
    isInvited: async (email) => (await findInvitation(db, email)) !== null,
    markAccepted: (email, acceptedAt) => markInvitationAccepted(db, email, acceptedAt),
  }
}
