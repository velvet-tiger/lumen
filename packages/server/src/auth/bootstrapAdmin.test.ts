import { and, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import type { Database } from '../db/connection.ts'
import { runMigrations } from '../db/migrations.ts'
import { auditEntry, invitation, platformAdmin, user } from '../db/schema/index.ts'
import { createTestApp, signInWithGoogle, testAuthConfig, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createScratchDatabase } from '../testing/scratchDatabase.ts'
import type { ScratchDatabase } from '../testing/scratchDatabase.ts'
import { bootstrapPlatformAdmin, describeBootstrapOutcome, hasEverHadPlatformAdmin, openBootstrapInvitation } from './bootstrapAdmin.ts'
import { createInvitation, findInvitation, revokeInvitation } from './invitations.ts'
import { makePlatformAdmin } from './makeAdmin.ts'
import { reinstateAccess, revokeAccess } from './revocation.ts'
import { isPlatformAdmin } from './platformAdmins.ts'

/**
 * The first platform admin (VEL-652), against real Postgres and the real
 * Better Auth sign-in. `make bootstrap` runs on the shared test database.
 * BOOTSTRAP_ADMIN_EMAIL depends on no admin ever having been granted, which
 * the shared database cannot promise, so each of its tests gets a new one.
 */

afterEach(() => {
  vi.unstubAllGlobals()
})

async function accountIdOf(db: Database, email: string): Promise<string> {
  const rows = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)
  const [row] = rows

  if (row === undefined) {
    throw new Error(`No account for ${email}`)
  }

  return row.id
}

const detailsEmail = z.object({ email: z.string() })

async function auditActions(db: Database, email: string): Promise<{ action: string; actorKind: string; surface: string }[]> {
  const rows = await db
    .select({ action: auditEntry.action, actorKind: auditEntry.actorKind, surface: auditEntry.surface, details: auditEntry.details, occurredAt: auditEntry.occurredAt })
    .from(auditEntry)
    .orderBy(auditEntry.occurredAt)

  return rows
    .filter((row) => detailsEmail.safeParse(row.details).data?.email === email)
    .map(({ action, actorKind, surface }) => ({ action, actorKind, surface }))
}

describe('make bootstrap', () => {
  let database: TestDatabase

  beforeAll(async () => {
    database = await connectTestDatabase()
  })

  afterAll(async () => {
    await database.close()
  })

  it('invites a new address and makes it a platform admin at its first sign-in, once', async () => {
    const email = uniqueEmail('bootstrap-new')

    const outcome = await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })

    expect(outcome).toEqual({ kind: 'pending', email })
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBe('command')
    expect(await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'already_pending', email })

    const app = createTestApp(database.db, silentLogger)
    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBeNull()
    const accountId = await accountIdOf(database.db, email)
    expect(await isPlatformAdmin(database.db, accountId)).toBe(true)
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBeNull()
    expect(await auditActions(database.db, email)).toEqual([
      { action: 'invitation.created', actorKind: 'operator', surface: 'cli' },
      { action: 'platform_admin.grant_pending', actorKind: 'operator', surface: 'cli' },
      { action: 'platform_admin.granted', actorKind: 'account', surface: 'ui' },
    ])

    expect(await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'already_admin', email })
  })

  it('grants platform admin at once to an account that already exists', async () => {
    const email = uniqueEmail('bootstrap-existing')
    await createInvitation(database.db, { email, invitedBy: null })
    await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email))
    const accountId = await accountIdOf(database.db, email)

    expect(await isPlatformAdmin(database.db, accountId)).toBe(false)

    expect(await bootstrapPlatformAdmin(database.db, { email: email.toUpperCase(), allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'granted', email })
    expect(await isPlatformAdmin(database.db, accountId)).toBe(true)
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBeNull()
  })

  it('refuses a revoked address, and leaves it revoked and unmarked', async () => {
    const email = uniqueEmail('bootstrap-revoked')
    await createInvitation(database.db, { email, invitedBy: null })
    await revokeInvitation(database.db, email, new Date())

    expect(await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'revoked', email })

    const found = await findInvitation(database.db, email)
    expect(found?.revokedAt).toBeInstanceOf(Date)
    expect(found?.pendingAdminGrant).toBeNull()
  })

  it('drops the mark when access is revoked, so reinstating gives back no admin', async () => {
    const email = uniqueEmail('bootstrap-revoke-reinstate')
    await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })
    const operator = { actor: { kind: 'operator' }, surface: 'cli' } as const

    await revokeAccess(database.db, { ...operator, email, now: new Date(), allowedDomains: testAuthConfig.allowedDomains })
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBeNull()
    await reinstateAccess(database.db, { ...operator, email })

    const attempt = await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBeNull()
    expect(await isPlatformAdmin(database.db, await accountIdOf(database.db, email))).toBe(false)
  })

  it('replaces a mark from the setting with its own, which always applies', async () => {
    const email = uniqueEmail('bootstrap-over-setting')
    await createInvitation(database.db, { email, invitedBy: null })
    await database.db.update(invitation).set({ pendingAdminGrant: 'setting' }).where(eq(invitation.email, email))

    expect(await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'pending', email })
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBe('command')

    // The shared database already has admins, so a setting mark would be withdrawn here.
    await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email))
    expect(await isPlatformAdmin(database.db, await accountIdOf(database.db, email))).toBe(true)
  })

  it('clears an old mark when it grants at once', async () => {
    const email = uniqueEmail('bootstrap-stale-mark')
    await createInvitation(database.db, { email, invitedBy: null })
    await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email))
    await database.db.update(invitation).set({ pendingAdminGrant: 'setting' }).where(eq(invitation.email, email))

    expect(await bootstrapPlatformAdmin(database.db, { email, allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'granted', email })
    expect((await findInvitation(database.db, email))?.pendingAdminGrant).toBeNull()
  })

  it('refuses an address outside the allowed domains, or not an address, and writes nothing', async () => {
    const outside = uniqueEmail('bootstrap-outside', 'elsewhere.example')

    expect(await bootstrapPlatformAdmin(database.db, { email: outside, allowedDomains: testAuthConfig.allowedDomains })).toMatchObject({ kind: 'domain_not_allowed' })
    expect(await bootstrapPlatformAdmin(database.db, { email: 'not-an-address', allowedDomains: testAuthConfig.allowedDomains })).toEqual({ kind: 'invalid_email', input: 'not-an-address' })
    expect(await findInvitation(database.db, outside)).toBeNull()
  })

  it('describes every outcome in one line', () => {
    expect(describeBootstrapOutcome({ kind: 'pending', email: 'a@example.com' })).toMatch(/first sign in/u)
    expect(describeBootstrapOutcome({ kind: 'revoked', email: 'a@example.com' })).toMatch(/lumen reinstate a@example\.com/u)
  })
})

describe('BOOTSTRAP_ADMIN_EMAIL', () => {
  let scratch: ScratchDatabase | null = null

  /** A new, migrated Lumen that has never had a platform admin. */
  async function freshLumen(): Promise<Database> {
    scratch = await createScratchDatabase('bootstrap')
    await runMigrations(scratch.url, fixtureInstance.migrationsFolder, silentLogger)
    return scratch.db
  }

  afterEach(async () => {
    await scratch?.drop()
    scratch = null
  })

  function appWithSetting(db: Database, bootstrapAdminEmail: string) {
    return createTestApp(db, silentLogger, { ...testAuthConfig, bootstrapAdminEmail })
  }

  it('lets the address sign in uninvited on a new Lumen and makes it the first platform admin', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('first-admin')
    const app = appWithSetting(db, email)

    expect(await hasEverHadPlatformAdmin(db)).toBe(false)

    const attempt = await signInWithGoogle(app, workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBeNull()
    expect(attempt.jar.names()).toContain('lumen.session_token')
    expect(await isPlatformAdmin(db, await accountIdOf(db, email))).toBe(true)

    const found = await findInvitation(db, email)
    expect(found?.acceptedAt).toBeInstanceOf(Date)
    expect(found?.pendingAdminGrant).toBeNull()
    expect(await auditActions(db, email)).toEqual([
      { action: 'invitation.created', actorKind: 'anonymous', surface: 'ui' },
      { action: 'platform_admin.grant_pending', actorKind: 'anonymous', surface: 'ui' },
      { action: 'platform_admin.granted', actorKind: 'account', surface: 'ui' },
    ])

    // The session holds: the re-check on every request finds the invitation.
    const session = await app.request('/v1/session', { headers: { cookie: attempt.jar.header() } })
    expect(session.status).toBe(200)
  })

  it('still refuses every other uninvited address', async () => {
    const db = await freshLumen()
    const app = appWithSetting(db, uniqueEmail('first-admin'))
    const other = uniqueEmail('someone-else')

    const attempt = await signInWithGoogle(app, workspaceClaims(other))

    expect(attempt.location.searchParams.get('error')).toBe('not_invited')
    expect(await findInvitation(db, other)).toBeNull()
  })

  it('does nothing once any platform admin has been granted, even after that admin is removed', async () => {
    const db = await freshLumen()
    const admin = uniqueEmail('earlier-admin')
    await createInvitation(db, { email: admin, invitedBy: null })
    await signInWithGoogle(createTestApp(db, silentLogger), workspaceClaims(admin))
    await makePlatformAdmin(db, { email: admin })
    await db.delete(platformAdmin)

    const email = uniqueEmail('late-bootstrap')
    const attempt = await signInWithGoogle(appWithSetting(db, email), workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBe('not_invited')
    expect(await findInvitation(db, email)).toBeNull()
  })

  it('writes nothing for an identity sign-in would refuse for another reason', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('unverified')

    const attempt = await signInWithGoogle(appWithSetting(db, email), workspaceClaims(email, { email_verified: false }))

    expect(attempt.location.searchParams.get('error')).not.toBeNull()
    expect(await findInvitation(db, email)).toBeNull()
  })

  it('writes nothing for the bootstrap address from the wrong Google Workspace', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('wrong-workspace')

    const attempt = await signInWithGoogle(appWithSetting(db, email), workspaceClaims(email, { hd: 'elsewhere.example' }))

    expect(attempt.location.searchParams.get('error')).not.toBeNull()
    expect(await findInvitation(db, email)).toBeNull()
  })

  it('keeps a revoked address out', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('revoked-bootstrap')
    await createInvitation(db, { email, invitedBy: null })
    await revokeInvitation(db, email, new Date())

    const attempt = await signInWithGoogle(appWithSetting(db, email), workspaceClaims(email))

    expect(attempt.location.searchParams.get('error')).toBe('not_invited')
    expect((await findInvitation(db, email))?.pendingAdminGrant).toBeNull()
  })

  it('withdraws a grant it marked if another admin was granted before the sign-in', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('withdrawn')

    expect(await openBootstrapInvitation(db, email)).toBe('opened')

    const admin = uniqueEmail('other-admin')
    await createInvitation(db, { email: admin, invitedBy: null })
    await signInWithGoogle(createTestApp(db, silentLogger), workspaceClaims(admin))
    await makePlatformAdmin(db, { email: admin })

    const attempt = await signInWithGoogle(appWithSetting(db, email), workspaceClaims(email))

    // Still invited, so the sign-in works, but no admin comes of it.
    expect(attempt.location.searchParams.get('error')).toBeNull()
    expect(await isPlatformAdmin(db, await accountIdOf(db, email))).toBe(false)
    expect((await findInvitation(db, email))?.pendingAdminGrant).toBeNull()
    const granted = await db
      .select({ id: auditEntry.id })
      .from(auditEntry)
      .where(and(eq(auditEntry.action, 'platform_admin.granted'), eq(auditEntry.targetId, await accountIdOf(db, email))))
    expect(granted).toHaveLength(0)
    expect((await auditActions(db, email)).map((entry) => entry.action)).toContain('platform_admin.grant_withdrawn')
  })

  it('leaves the column constraint to refuse an unknown pending grant', async () => {
    const db = await freshLumen()
    const email = uniqueEmail('constraint')
    await createInvitation(db, { email, invitedBy: null })

    await expect(db.execute(sql`update invitation set pending_admin_grant = 'other' where email = ${email}`)).rejects.toThrow()
    expect(await db.select({ grant: invitation.pendingAdminGrant }).from(invitation).where(eq(invitation.email, email))).toEqual([{ grant: null }])
  })
})
