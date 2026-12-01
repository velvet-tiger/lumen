import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createInvitation } from '../auth/invitations.ts'
import { invitation, session, user } from '../db/schema/index.ts'
import { createTestApp, noApiKeys, noRateLimits, signedOutAuthenticator, signInWithGoogle, testAuthConfig, testClientIp, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { accountOf, requireSession } from './requireSession.ts'
import type { SessionVariables } from './requireSession.ts'

/**
 * Withdrawn access ends a session on Better Auth's own endpoints too, not
 * only on GET /v1/session. Without the guard, get-session and update-user
 * would still accept a revoked person's cookie.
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

interface SignedIn {
  readonly cookie: string
  readonly email: string
}

async function signIn(config = testAuthConfig): Promise<SignedIn> {
  const email = uniqueEmail('guarded')
  await createInvitation(database.db, { email, invitedBy: null })
  const attempt = await signInWithGoogle(createTestApp(database.db, silentLogger, config), workspaceClaims(email), {
    origin: config.url,
  })

  expect(attempt.location.searchParams.get('error')).toBeNull()

  return { cookie: attempt.jar.header(), email }
}

async function uninvite(email: string): Promise<void> {
  await database.db.delete(invitation).where(eq(invitation.email, email))
}

async function sessionCount(email: string): Promise<number> {
  const rows = await database.db
    .select({ id: session.id })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(eq(user.email, email))
  return rows.length
}

function getSession(cookie: string): RequestInit {
  return { headers: { cookie, 'x-forwarded-for': testClientIp() } }
}

function updateName(cookie: string, name: string, origin: string = testAuthConfig.url): RequestInit {
  return {
    method: 'POST',
    headers: { cookie, origin, 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
    body: JSON.stringify({ name }),
  }
}

/** Asserts `response` clears the session cookie named `name`. */
function expectSessionCookieCleared(response: Response, name: string): void {
  const cleared = response.headers.getSetCookie().find((header) => header.startsWith(`${name}=;`))

  expect(cleared).toBeDefined()
  expect(cleared).toMatch(/Max-Age=0/u)
  expect(cleared).toMatch(/Path=\//u)
}

describe('the guard on Better Auth endpoints', () => {
  it('leaves a person with access alone', async () => {
    const { cookie, email } = await signIn()
    const app = createTestApp(database.db, silentLogger)

    const current = await app.request('/v1/auth/get-session', getSession(cookie))
    expect(current.status).toBe(200)
    expect(JSON.stringify(await current.json())).toContain(email)

    // update-user is closed for everyone: names come from Google (ADR-0003).
    // A live session passes the guard and gets Better Auth's 404.
    expect((await app.request('/v1/auth/update-user', updateName(cookie, 'Renamed Person'))).status).toBe(404)
  })

  it('answers 401 from get-session once the invitation is deleted, ends the session and clears the cookie', async () => {
    const { cookie, email } = await signIn()
    const app = createTestApp(database.db, silentLogger)
    await uninvite(email)

    const response = await app.request('/v1/auth/get-session', getSession(cookie))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
    expectSessionCookieCleared(response, 'lumen.session_token')
    expect(await sessionCount(email)).toBe(0)
  })

  it('answers 401 from update-user once the invitation is deleted, and changes nothing', async () => {
    const { cookie, email } = await signIn()
    const app = createTestApp(database.db, silentLogger)
    await uninvite(email)

    const response = await app.request('/v1/auth/update-user', updateName(cookie, 'Should Not Stick'))

    expect(response.status).toBe(401)
    expectSessionCookieCleared(response, 'lumen.session_token')
    const [row] = await database.db.select({ name: user.name }).from(user).where(eq(user.email, email))
    expect(row?.name).toBe('Test Person')
  })

  it('answers 401 from get-session once the domain is no longer allowed', async () => {
    const { cookie, email } = await signIn()
    const narrowed = createTestApp(database.db, silentLogger, { ...testAuthConfig, allowedDomains: ['example.net'] })

    expect((await narrowed.request('/v1/auth/get-session', getSession(cookie))).status).toBe(401)
    expect(await sessionCount(email)).toBe(0)
  })

  it('clears the __Secure- cookie, marked Secure, when Lumen is served over https', async () => {
    const httpsConfig = { ...testAuthConfig, url: 'https://lumen.example.invalid' }
    const { cookie, email } = await signIn(httpsConfig)
    const app = createTestApp(database.db, silentLogger, httpsConfig)
    await uninvite(email)

    const response = await app.request('/v1/auth/get-session', getSession(cookie))

    expect(response.status).toBe(401)
    expectSessionCookieCleared(response, '__Secure-lumen.session_token')
    const cleared = response.headers.getSetCookie().find((header) => header.startsWith('__Secure-lumen.session_token=;'))
    expect(cleared).toMatch(/; Secure/u)
  })

  it('still lets a revoked person sign out and start sign-in again', async () => {
    const { cookie, email } = await signIn()
    const app = createTestApp(database.db, silentLogger)
    await uninvite(email)

    const signOut = await app.request('/v1/auth/sign-out', {
      method: 'POST',
      headers: { cookie, origin: testAuthConfig.url, 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
      body: '{}',
    })
    expect(signOut.status).toBe(200)

    const start = await app.request('/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { cookie, origin: testAuthConfig.url, 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
      body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
    })
    expect(start.status).toBe(200)
  })

  it('passes a request with no session straight to Better Auth', async () => {
    const response = await createTestApp(database.db, silentLogger).request('/v1/auth/get-session', getSession(''))

    expect(response.status).toBe(200)
    expect(await response.json()).toBeNull()
  })
})

describe('GET /v1/session after revocation', () => {
  it('clears the session cookie as well as answering 401', async () => {
    const { cookie, email } = await signIn()
    await uninvite(email)

    const response = await createTestApp(database.db, silentLogger).request('/v1/session', { headers: { cookie } })

    expect(response.status).toBe(401)
    expectSessionCookieCleared(response, 'lumen.session_token')
  })
})

describe('two route groups guarding one path', () => {
  it('read the session once per request, and both see the account', async () => {
    const lookUpSession = vi.fn(() => Promise.resolve({ account: { id: 'acc-1', name: 'Once', email: 'once@example.com' }, setCookies: [] }))
    const dependencies = {
      auth: { ...signedOutAuthenticator, lookUpSession },
      access: { allowedDomains: ['example.com'], isInvited: () => Promise.resolve(true) },
      logger: silentLogger,
      apiKeys: noApiKeys,
      rateLimits: noRateLimits,
      publicOrigin: testAuthConfig.url,
    }
    const outer = new Hono<{ Variables: SessionVariables }>()
    outer.use('/v1/things/*', requireSession(dependencies))
    const inner = new Hono<{ Variables: SessionVariables }>()
    inner.use('/v1/things/:id/parts/*', requireSession(dependencies))
    inner.get('/v1/things/:id/parts', (c) => c.json({ account: accountOf(c).id }))
    const app = new Hono()
    app.route('/', outer)
    app.route('/', inner)

    const response = await app.request('/v1/things/x/parts')

    expect(await response.json()).toEqual({ account: 'acc-1' })
    expect(lookUpSession).toHaveBeenCalledTimes(1)
  })
})
