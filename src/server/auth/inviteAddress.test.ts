import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { invitation } from '../db/schema/index.ts'
import { FROM_COMMAND_LINE, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { findInvitation, markInvitationAccepted } from './invitations.ts'
import { describeInviteOutcome, inviteAddress } from './inviteAddress.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const allowedDomains = ['example.com']

async function rowsFor(email: string): Promise<number> {
  return (await database.db.select().from(invitation).where(eq(invitation.email, email))).length
}

describe('inviteAddress', () => {
  it('stores a new invitation, lowercased, with no inviter and not yet accepted', async () => {
    const email = uniqueEmail('new')

    const outcome = await inviteAddress(database.db, { email: ` ${email.toUpperCase()} `, allowedDomains, ...FROM_COMMAND_LINE })

    expect(outcome).toEqual({ kind: 'invited', email })
    expect(await findInvitation(database.db, email)).toMatchObject({ email, invitedBy: null, acceptedAt: null })
  })

  it('is a no-op the second time, and says so', async () => {
    const email = uniqueEmail('repeat')
    await inviteAddress(database.db, { email, allowedDomains, ...FROM_COMMAND_LINE })

    const again = await inviteAddress(database.db, { email: email.toUpperCase(), allowedDomains, ...FROM_COMMAND_LINE })

    expect(again).toEqual({ kind: 'already_invited', email })
    expect(describeInviteOutcome(again)).toContain('already invited')
    expect(await rowsFor(email)).toBe(1)
  })

  it('does not reset an accepted invitation when invited again', async () => {
    const email = uniqueEmail('accepted')
    await inviteAddress(database.db, { email, allowedDomains, ...FROM_COMMAND_LINE })
    const acceptedAt = new Date('2026-11-01T00:00:00Z')
    await markInvitationAccepted(database.db, email, acceptedAt)

    await inviteAddress(database.db, { email, allowedDomains, ...FROM_COMMAND_LINE })

    expect((await findInvitation(database.db, email))?.acceptedAt).toEqual(acceptedAt)
  })

  it('refuses an address outside the allowed domains and stores nothing', async () => {
    const email = uniqueEmail('outside', 'example.org')

    const outcome = await inviteAddress(database.db, { email, allowedDomains, ...FROM_COMMAND_LINE })

    expect(outcome.kind).toBe('domain_not_allowed')
    expect(describeInviteOutcome(outcome)).toContain('AUTH_ALLOWED_DOMAINS')
    expect(await rowsFor(email)).toBe(0)
  })

  it.each(['not-an-email', 'person@', '@example.com', ''])('refuses "%s" as not an address', async (input) => {
    expect((await inviteAddress(database.db, { email: input, allowedDomains, ...FROM_COMMAND_LINE })).kind).toBe('invalid_email')
  })
})

describe('markInvitationAccepted', () => {
  it('keeps the first acceptance time', async () => {
    const email = uniqueEmail('first-time')
    await inviteAddress(database.db, { email, allowedDomains, ...FROM_COMMAND_LINE })
    const first = new Date('2026-11-01T00:00:00Z')

    await markInvitationAccepted(database.db, email, first)
    await markInvitationAccepted(database.db, email, new Date('2026-11-02T00:00:00Z'))

    expect((await findInvitation(database.db, email))?.acceptedAt).toEqual(first)
  })

  it('does nothing for an address with no invitation', async () => {
    const email = uniqueEmail('never-invited')

    await expect(markInvitationAccepted(database.db, email, new Date())).resolves.toBeUndefined()
    expect(await rowsFor(email)).toBe(0)
  })
})
