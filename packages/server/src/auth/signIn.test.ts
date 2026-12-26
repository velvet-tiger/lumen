import { DrizzleQueryError, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createApp } from '../app.ts'
import { createDatabaseProbe } from '../db/probe.ts'
import { account, invitation, user } from '../db/schema/index.ts'
import {
  createTestApp,
  noActivityFeed,
  noAuditLog,
  noLinks,
  noCoverage,
  noExternalRefs,
  noSearch,
  noPlatformAdmins, noHandbook, noAttachments, instanceRail, noTags, noContractingEntities, noKelpie, noKelpieMembers, noKelpieWebhooks, noRecords, noRecordTypes,
  noSessionAccess,
  noWorkspaces,
  signInWithGoogle,
  TEST_CLIENT_IP_SOURCE,
  testAuthConfig,
  testClientIp,
  noApiKeys,
  noOAuthConnections,
  noRateLimits,
  uniqueEmail,
  workspaceClaims,
} from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { createAuth } from './createAuth.ts'
import { createInvitation, findInvitation } from './invitations.ts'

const twoDomains = { ...testAuthConfig, allowedDomains: ['example.com', 'example.org'] }

/** A sign-in start request, as the browser sends it. */
function startRequest(body: object, clientIp: string = testClientIp()): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: testAuthConfig.url, 'x-forwarded-for': clientIp },
    body: JSON.stringify(body),
  }
}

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

  it('logs a sign-in with the account id, and no address', async () => {
    const email = uniqueEmail('logged')
    await invite(email)
    const { logger, lines } = createRecordingLogger()

    await signInWithGoogle(createTestApp(database.db, logger), workspaceClaims(email))

    const [account] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))
    const signedIn = lines.find((line) => line.includes('auth: signed in'))
    expect(signedIn).toContain(account?.id ?? 'no account')
    // The audit log keeps the address. The log stream carries ids only.
    expect(lines.join('\n')).not.toContain(email)
    expect(lines.join('\n')).not.toContain('test-access-token')
  })

  it.each(['callbackURL', 'errorCallbackURL'])('refuses to start sign-in with a %s on another origin', async (field) => {
    const app = createTestApp(database.db, silentLogger)

    const response = await app.request(
      '/v1/auth/sign-in/social',
      startRequest({ provider: 'google', callbackURL: '/', [field]: 'https://attacker.example.invalid/' }),
    )

    expect(response.status).toBe(403)
  })

  it('accepts either of two allowed domains when Google vouches for that Workspace', async () => {
    const app = createTestApp(database.db, silentLogger, twoDomains)

    for (const domain of ['example.com', 'example.org']) {
      const email = uniqueEmail('two-domains', domain)
      await invite(email)

      const attempt = await signInWithGoogle(app, workspaceClaims(email))

      expect(attempt.location.searchParams.get('error')).toBeNull()
      expect(await accountsWithEmail(email)).toBe(1)
    }
  })

  it('refuses an address in an allowed domain whose Workspace is not allowed', async () => {
    // With two domains Lumen asks Google for any Workspace, so the gate, not
    // Google, must check the hd claim.
    const email = uniqueEmail('other-workspace')
    await invite(email)
    const { logger, lines } = createRecordingLogger()
    const app = createTestApp(database.db, logger, twoDomains)

    const attempt = await signInWithGoogle(app, workspaceClaims(email, { hd: 'example.net' }))

    expect(attempt.location.searchParams.get('error')).toBe('workspace_not_allowed')
    expect(await accountsWithEmail(email)).toBe(0)
    expect(lines.some((line) => line.includes('workspace_not_allowed') && line.includes('example.net'))).toBe(true)
  })

  it('keeps none of Google\'s tokens on the account, after the first or a later sign-in', async () => {
    const email = uniqueEmail('no-tokens')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)
    const claims = workspaceClaims(email)

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await signInWithGoogle(app, claims)

      const rows = await database.db
        .select({ accessToken: account.accessToken, refreshToken: account.refreshToken, idToken: account.idToken })
        .from(account)
        .innerJoin(user, eq(user.id, account.userId))
        .where(eq(user.email, email))

      expect(rows).toEqual([{ accessToken: null, refreshToken: null, idToken: null }])
    }
  })

  it('refuses sign-in with a Google ID token posted directly', async () => {
    const email = uniqueEmail('id-token')
    await invite(email)
    const app = createTestApp(database.db, silentLogger)

    const response = await app.request(
      '/v1/auth/sign-in/social',
      startRequest({ provider: 'google', idToken: { token: 'header.payload.signature' } }),
    )

    // Better Auth's answer when the provider's ID token path is switched off,
    // rather than a failed check of the token.
    expect(response.status).toBe(404)
    expect(JSON.stringify(await response.json())).toContain('ID_TOKEN_NOT_SUPPORTED')
    expect(await accountsWithEmail(email)).toBe(0)
  })

  it('limits how often one client may start sign-in', async () => {
    const app = createTestApp(database.db, silentLogger)
    const clientIp = testClientIp()
    const statuses: number[] = []

    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await app.request('/v1/auth/sign-in/social', startRequest({ provider: 'google', callbackURL: '/' }, clientIp))
      statuses.push(response.status)
    }

    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true)
    expect(statuses[10]).toBe(429)

    const otherClient = await app.request('/v1/auth/sign-in/social', startRequest({ provider: 'google', callbackURL: '/' }))
    expect(otherClient.status).toBe(200)
  })

  it('still signs the person in when recording the invitation as accepted fails', async () => {
    const email = uniqueEmail('accept-fails')
    await invite(email)
    const { logger, lines } = createRecordingLogger()
    const app = createApp({
      logger,
      probe: createDatabaseProbe(database.db),
      auth: createAuth({
        config: testAuthConfig,
        db: database.db,
        logger,
        invitations: {
          isInvited: () => Promise.resolve(true),
          markAccepted: () =>
            Promise.reject(new DrizzleQueryError('update "invitation" set ...', [email], new Error('connection lost'))),
        },
        now: () => new Date(),
      }),
      sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE,
      webDirectory: null,
    })

    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBeNull()
    expect(attempt.jar.names()).toContain('lumen.session_token')
    const failure = lines.find((line) => line.includes('could not record the invitation'))
    expect(failure).toContain('connection lost')
    // The query's parameters, which hold the address here, stay out of the log.
    expect(failure).not.toContain(email)
  })

  it('offers no email and password sign-up', async () => {
    const app = createTestApp(database.db, silentLogger)
    const email = uniqueEmail('password')

    const response = await app.request(
      '/v1/auth/sign-up/email',
      startRequest({ email, password: 'a-long-test-password', name: 'Test Person' }),
    )

    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(await accountsWithEmail(email)).toBe(0)
  })
})
