import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { session, user } from '../db/schema/index.ts'
import { FROM_COMMAND_LINE, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_INSTANCE_NODE_ARGUMENTS } from '../testing/fixtureInstance/nodeArguments.ts'
import { createInvitation, createInvitationLookup, deleteUnusedInvitation, findInvitation } from './invitations.ts'
import { inviteAddress } from './inviteAddress.ts'
import { reinstateAccess, revokeAccess } from './revocation.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** An invited address with an account and one live session. */
async function invitedWithSession(): Promise<{ readonly email: string; readonly accountId: string }> {
  const email = uniqueEmail('revocation')
  const accountId = randomUUID()
  await createInvitation(database.db, { email, invitedBy: null })
  await database.db.insert(user).values({ id: accountId, name: 'Person', email })
  await database.db
    .insert(session)
    .values({ id: randomUUID(), token: randomUUID(), userId: accountId, expiresAt: new Date(Date.now() + 60_000) })
  return { email, accountId }
}

async function sessionCount(accountId: string): Promise<number> {
  return (await database.db.select().from(session).where(eq(session.userId, accountId))).length
}

function run(script: string, args: readonly string[]): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const path = fileURLToPath(new URL(script, import.meta.url))

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, path, ...args], { env: { DATABASE_URL: database.url, LOG_LEVEL: 'error', AUTH_ALLOWED_DOMAINS: testAuthConfig.allowedDomains.join(',') } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

describe('revokeAccess', () => {
  it('marks the invitation revoked, ends the sessions, and a repeat changes nothing', async () => {
    const { email, accountId } = await invitedWithSession()
    const lookup = createInvitationLookup(database.db)

    expect(await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })).toEqual({ kind: 'revoked', email, sessionsEnded: 1 })
    expect(await sessionCount(accountId)).toBe(0)
    expect(await lookup.isInvited(email)).toBe(false)

    const revokedAt = (await findInvitation(database.db, email))?.revokedAt
    expect(await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })).toEqual({ kind: 'already_revoked', email, sessionsEnded: 0 })
    expect((await findInvitation(database.db, email))?.revokedAt).toEqual(revokedAt)
  })

  it('refuses an address with no invitation', async () => {
    const email = uniqueEmail('never-invited')

    expect(await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })).toEqual({ kind: 'not_invited', email })
  })

  it('stops make invite, and deleting unused invitations, from undoing it', async () => {
    const { email } = await invitedWithSession()
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })

    expect(await inviteAddress(database.db, { email, allowedDomains: ['example.com'], ...FROM_COMMAND_LINE })).toEqual({ kind: 'revoked', email })
    expect(await deleteUnusedInvitation(database.db, email, (await findInvitation(database.db, email))?.invitedBy ?? '')).toBeNull()
    expect((await findInvitation(database.db, email))?.revokedAt).toBeInstanceOf(Date)
  })
})

describe('reinstateAccess', () => {
  it('clears the revocation once, and a repeat changes nothing', async () => {
    const { email } = await invitedWithSession()
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })

    expect(await reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })).toEqual({ kind: 'reinstated', email })
    expect(await createInvitationLookup(database.db).isInvited(email)).toBe(true)
    expect(await reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })).toEqual({ kind: 'not_revoked', email })
  })
})

describe('npm run revoke and npm run reinstate', () => {
  it('revoke and reinstate an address, and exit 0 on a repeat', async () => {
    const { email, accountId } = await invitedWithSession()

    const revoked = await run('./revoke.ts', [email])
    expect(revoked).toMatchObject({ code: 0, stderr: '' })
    expect(revoked.stdout).toContain(`Revoked ${email}. Ended 1 session(s).`)
    expect(await sessionCount(accountId)).toBe(0)
    expect((await run('./revoke.ts', [email])).code).toBe(0)

    const reinstated = await run('./reinstate.ts', [email])
    expect(reinstated).toMatchObject({ code: 0, stderr: '' })
    expect(reinstated.stdout).toContain(`Reinstated ${email}.`)
    expect((await run('./reinstate.ts', [email])).stdout).toContain('Nothing changed.')
  })

  it('exit 1 for an address with no invitation', async () => {
    const email = uniqueEmail('cli-none')

    expect((await run('./revoke.ts', [email])).code).toBe(1)
    expect((await run('./reinstate.ts', [email])).code).toBe(1)
  })
})
