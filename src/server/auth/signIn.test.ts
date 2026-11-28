import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { invitation, user } from '../db/schema/index.ts'
import {
  createTestApp,
  signInWithGoogle,
  testAuthConfig,
  uniqueEmail,
  workspaceClaims,
} from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { createInvitation, findInvitation } from './invitations.ts'

/**
 * The whole Google sign-in, against real Postgres and real Better Auth. Only
 * Google's token endpoint is stubbed (see testing/auth.ts). The real Google
 * consent screen cannot run in a test.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function invite(email: string): Promise<void> {
  await createInvitation(database.db, { email, invitedBy: null })
}

async function accountsWithEmail(email: string): Promise<number> {
  const rows = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email.toLowerCase()))
  return rows.length
}

describe('Google sign-in', () => {
  it('creates an account and a session for an invited address in an allowed domain', async () => {
    const email = uniqueEmail('invited')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.status).toBe(302)
    expect(attempt.location.pathname).toBe('/')
    expect(attempt.location.searchParams.get('error')).toBeNull()
    expect(attempt.jar.names()).toContain('lumen.session_token')
    expect(await accountsWithEmail(email)).toBe(1)
  })

  it('marks the invitation accepted on the first sign-in, and keeps that time after later ones', async () => {
    const email = uniqueEmail('accepting')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    expect((await findInvitation(database.db, email))?.acceptedAt).toBeNull()

    const claims = workspaceClaims(email)
    await signInWithGoogle(app, claims)
    const firstAcceptedAt = (await findInvitation(database.db, email))?.acceptedAt

    expect(firstAcceptedAt).toBeInstanceOf(Date)

    await signInWithGoogle(app, claims)

    expect((await findInvitation(database.db, email))?.acceptedAt).toEqual(firstAcceptedAt)
  })

  it('treats the invitation address without regard to case', async () => {
    const email = uniqueEmail('mixedcase')
    await invite(email.toUpperCase())
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBeNull()
  })

  it('refuses an address with no invitation, and creates nothing', async () => {
    const email = uniqueEmail('uninvited')
    const { logger, lines } = createRecordingLogger()
    const app = createTestApp(database.db, logger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.status).toBe(302)
    expect(attempt.location.searchParams.get('error')).toBe('not_invited')
    expect(attempt.jar.names()).not.toContain('lumen.session_token')
    expect(await accountsWithEmail(email)).toBe(0)
    expect(lines.some((line) => line.includes('sign-in refused') && line.includes('not_invited'))).toBe(true)
  })

  it('refuses an invited address outside the allowed domains', async () => {
    const email = uniqueEmail('elsewhere', 'example.org')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email, { hd: 'example.com' }))

    expect(attempt.location.searchParams.get('error')).toBe('domain_not_allowed')
    expect(await accountsWithEmail(email)).toBe(0)
  })

  it('refuses a subdomain of an allowed domain', async () => {
    const email = uniqueEmail('subdomain', 'mail.example.com')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email, { hd: 'example.com' }))

    expect(attempt.location.searchParams.get('error')).toBe('domain_not_allowed')
  })

  it('refuses an address Google has not verified', async () => {
    const email = uniqueEmail('unverified')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, workspaceClaims(email, { email_verified: false }))

    expect(attempt.location.searchParams.get('error')).toBe('email_unverified')
    expect(await accountsWithEmail(email)).toBe(0)
  })

  it('refuses a Google account outside a Workspace, before the invitation is checked', async () => {
    const email = uniqueEmail('personal')
    await invite(email)
    const { hd: _hd, ...personal } = workspaceClaims(email)
    const app = createTestApp(database.db, silentLogger)

    const attempt = await signInWithGoogle(app, personal)

    // Better Auth's Google provider rejects the missing `hd` claim itself, so
    // the gate never sees the identity.
    expect(attempt.location.searchParams.get('error')).toBe('unable_to_get_user_info')
    expect(await accountsWithEmail(email)).toBe(0)
  })

  it('refuses an existing account once its invitation is deleted', async () => {
    const email = uniqueEmail('revoked')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)
    const claims = workspaceClaims(email)

    expect((await signInWithGoogle(app, claims)).location.searchParams.get('error')).toBeNull()

    await database.db.delete(invitation).where(eq(invitation.email, email))

    const again = await signInWithGoogle(app, claims)

    expect(again.location.searchParams.get('error')).toBe('not_invited')
    expect(again.jar.names()).not.toContain('lumen.session_token')
  })

  it('refuses an existing account once its domain is no longer allowed', async () => {
    const email = uniqueEmail('domain-removed')
    await invite(email)
    const claims = workspaceClaims(email)

    expect((await signInWithGoogle(createTestApp(database.db, silentLogger), claims)).location.searchParams.get('error')).toBeNull()

    // The same database, after a restart with a different domain list.
    const narrowedApp = createTestApp(database.db, silentLogger, { ...testAuthConfig, allowedDomains: ['example.net'] })

    const again = await signInWithGoogle(narrowedApp, { ...claims, hd: 'example.net' })

    expect(again.location.searchParams.get('error')).toBe('domain_not_allowed')
    expect(again.jar.names()).not.toContain('lumen.session_token')
  })

  it('logs a sign-in with the account address', async () => {
    const email = uniqueEmail('logged')
    await invite(email)
    const { logger, lines } = createRecordingLogger()

    await signInWithGoogle(createTestApp(database.db, logger), workspaceClaims(email))

    const signedIn = lines.find((line) => line.includes('auth: signed in'))
    expect(signedIn).toContain(email)
    expect(lines.join('\n')).not.toContain('test-access-token')
  })

  it.each(['callbackURL', 'errorCallbackURL'])('refuses to start sign-in with a %s on another origin', async (field) => {
    const app = createTestApp(database.db, silentLogger)

    const response = await app.request('/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url },
      body: JSON.stringify({ provider: 'google', callbackURL: '/', [field]: 'https://attacker.example.invalid/' }),
    })

    expect(response.status).toBe(403)
  })

  it('offers no email and password sign-up', async () => {
    const app = createTestApp(database.db, silentLogger)
    const email = uniqueEmail('password')

    const response = await app.request('/v1/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url },
      body: JSON.stringify({ email, password: 'a-long-test-password', name: 'Test Person' }),
    })

    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(await accountsWithEmail(email)).toBe(0)
  })
})
