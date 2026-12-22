import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { SESSION_LIFETIME_SECONDS } from '../auth/createAuth.ts'
import { createInvitation } from '../auth/invitations.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { invitation, session, user } from '../db/schema/index.ts'
import { createTestApp, signInWithGoogle, testAuthConfig, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'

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

async function sessionRowsFor(email: string): Promise<readonly { readonly expiresAt: Date; readonly createdAt: Date }[]> {
  return database.db
    .select({ expiresAt: session.expiresAt, createdAt: session.createdAt })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(eq(user.email, email))
}

/** Signs a fresh invited address in, and returns the browser's cookies. */
async function signedInCookies(name: string): Promise<{ readonly cookie: string; readonly email: string }> {
  const email = uniqueEmail('session')
  await createInvitation(database.db, { email, invitedBy: null })
  const attempt = await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email, { name }))

  expect(attempt.location.searchParams.get('error')).toBeNull()

  return { cookie: attempt.jar.header(), email }
}

describe('GET /v1/session', () => {
  it('answers 401 with no session cookie', async () => {
    const response = await createTestApp(database.db, silentLogger).request('/v1/session')

    expect(response.status).toBe(401)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
  })

  it('answers 401 for a cookie that names no session', async () => {
    const response = await createTestApp(database.db, silentLogger).request('/v1/session', {
      headers: { cookie: 'lumen.session_token=not-a-real-token.not-a-real-signature' },
    })

    expect(response.status).toBe(401)
  })

  it('answers with the account and no workspaces for a signed-in person', async () => {
    const { cookie, email } = await signedInCookies('Test Person')

    const response = await createTestApp(database.db, silentLogger).request('/v1/session', { headers: { cookie } })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      account: { name: 'Test Person', email },
      workspaces: [],
      canViewAuditLog: false,
      platformAdmin: false,
    })
  })

  it('offers the audit log to a platform admin and to a workspace owner, and to nobody else', async () => {
    const admin = await signedInCookies('Admin')
    const owner = await signedInCookies('Owner')
    const editor = await signedInCookies('Editor')
    const ids = await database.db.select({ id: user.id, email: user.email }).from(user).where(inArray(user.email, [admin.email, owner.email, editor.email]))
    const idOf = (email: string) => ids.find((row) => row.email === email)?.id ?? ''
    const workspace = await createTestWorkspace(database.db, 'audit-flag')
    await grantPlatformAdmin(database.db, idOf(admin.email))
    await addMembership(database.db, workspace.id, idOf(owner.email), 'owner')
    await addMembership(database.db, workspace.id, idOf(editor.email), 'editor')
    const app = createTestApp(database.db, silentLogger)

    for (const [person, expected] of [[admin, true], [owner, true], [editor, false]] as const) {
      const response = await app.request('/v1/session', { headers: { cookie: person.cookie } })

      expect(await response.json(), person.email).toMatchObject({ canViewAuditLog: expected })
    }
  })

  it('says whether the person is a platform admin, and gives their role in each workspace', async () => {
    const admin = await signedInCookies('Admin')
    const member = await signedInCookies('Member')
    const ids = await database.db.select({ id: user.id, email: user.email }).from(user).where(inArray(user.email, [admin.email, member.email]))
    const idOf = (email: string) => ids.find((row) => row.email === email)?.id ?? ''
    const workspace = await createTestWorkspace(database.db, 'admin-flag')
    await grantPlatformAdmin(database.db, idOf(admin.email))
    await addMembership(database.db, workspace.id, idOf(member.email), 'owner')
    const app = createTestApp(database.db, silentLogger)

    expect(await (await app.request('/v1/session', { headers: { cookie: admin.cookie } })).json()).toMatchObject({ platformAdmin: true, workspaces: [] })
    expect(await (await app.request('/v1/session', { headers: { cookie: member.cookie } })).json()).toMatchObject({
      platformAdmin: false,
      workspaces: [{ id: workspace.id, slug: workspace.slug, name: workspace.name, role: 'owner' }],
    })
  })

  it('shows the address as the name when Google gives no name', async () => {
    const { cookie, email } = await signedInCookies('')

    const response = await createTestApp(database.db, silentLogger).request('/v1/session', { headers: { cookie } })

    expect(await response.json()).toMatchObject({ account: { name: email, email } })
  })

  it('ends an open session on the next read once the invitation is deleted', async () => {
    const { cookie, email } = await signedInCookies('Uninvited Later')
    const { logger, lines } = createRecordingLogger()
    const app = createTestApp(database.db, logger)

    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(200)

    await database.db.delete(invitation).where(eq(invitation.email, email))

    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(401)
    expect(await sessionRowsFor(email)).toEqual([])
    expect(lines.some((line) => line.includes('sessions ended') && line.includes('not_invited'))).toBe(true)

    // Inviting the address again does not bring the old session back.
    await createInvitation(database.db, { email, invitedBy: null })
    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(401)
  })

  it('ends an open session on the next read once its domain is no longer allowed', async () => {
    const { cookie, email } = await signedInCookies('Domain Removed Later')
    const narrowed = createTestApp(database.db, silentLogger, { ...testAuthConfig, allowedDomains: ['example.net'] })

    expect((await narrowed.request('/v1/session', { headers: { cookie } })).status).toBe(401)
    expect(await sessionRowsFor(email)).toEqual([])
    expect((await createTestApp(database.db, silentLogger).request('/v1/session', { headers: { cookie } })).status).toBe(401)
  })

  it('gives a session a fixed twelve-hour lifetime that reading it does not extend', async () => {
    const { cookie, email } = await signedInCookies('Fixed Lifetime')
    const [before] = await sessionRowsFor(email)
    const app = createTestApp(database.db, silentLogger)

    expect(before).toBeDefined()
    const lifetimeMs = (before?.expiresAt.getTime() ?? 0) - (before?.createdAt.getTime() ?? 0)
    expect(Math.abs(lifetimeMs - SESSION_LIFETIME_SECONDS * 1000)).toBeLessThan(5_000)

    for (let read = 0; read < 3; read += 1) {
      const response = await app.request('/v1/session', { headers: { cookie } })
      expect(response.status).toBe(200)
      expect(response.headers.getSetCookie()).toEqual([])
    }

    expect((await sessionRowsFor(email))[0]?.expiresAt).toEqual(before?.expiresAt)
  })

  it('answers 401 once the session has expired', async () => {
    const { cookie, email } = await signedInCookies('Expired')
    const [account] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))
    await database.db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(session.userId, account?.id ?? ''))

    expect((await createTestApp(database.db, silentLogger).request('/v1/session', { headers: { cookie } })).status).toBe(401)
  })

  it('answers 401 after sign-out, and the session row is gone', async () => {
    const { cookie, email } = await signedInCookies('Signing Out')
    const app = createTestApp(database.db, silentLogger)

    const signOut = await app.request('/v1/auth/sign-out', {
      method: 'POST',
      headers: { cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
      body: '{}',
    })

    expect(signOut.status).toBe(200)

    const response = await app.request('/v1/session', { headers: { cookie } })

    expect(response.status).toBe(401)

    const [account] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))
    expect(account).toBeDefined()
    expect(await database.db.select().from(session).where(eq(session.userId, account?.id ?? ''))).toEqual([])
  })

  it('refuses sign-out from another origin', async () => {
    const { cookie } = await signedInCookies('Cross Origin')
    const app = createTestApp(database.db, silentLogger)

    const signOut = await app.request('/v1/auth/sign-out', {
      method: 'POST',
      headers: { cookie, origin: 'https://attacker.example.invalid', 'content-type': 'application/json' },
      body: '{}',
    })

    expect(signOut.status).toBe(403)
    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(200)
  })

  it('sets the session cookie HttpOnly and SameSite=Lax', async () => {
    const email = uniqueEmail('cookie')
    await createInvitation(database.db, { email, invitedBy: null })

    const attempt = await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email))
    const raw = attempt.jar.rawSetCookie('lumen.session_token')
    expect(raw).toMatch(/HttpOnly/iu)
    expect(raw).toMatch(/SameSite=Lax/iu)
    // http://localhost is not https, so the cookie must not be Secure there.
    expect(raw).not.toMatch(/Secure/iu)
  })

  it('marks the session cookie Secure when Lumen is served over https', async () => {
    const email = uniqueEmail('secure-cookie')
    await createInvitation(database.db, { email, invitedBy: null })
    const httpsConfig = { ...testAuthConfig, url: 'https://lumen.example.invalid' }
    const app = createTestApp(database.db, silentLogger, httpsConfig)

    const attempt = await signInWithGoogle(app, workspaceClaims(email), { origin: httpsConfig.url })
    const raw = attempt.jar.rawSetCookie('__Secure-lumen.session_token')

    expect(raw).toMatch(/; Secure/iu)
    expect(raw).toMatch(/HttpOnly/iu)
  })
})
