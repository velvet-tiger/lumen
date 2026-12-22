import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import type { SeedWorkspace } from '../instance/settings.ts'
import { createInvitation, findInvitation } from '../auth/invitations.ts'
import { inviteAddress } from '../auth/inviteAddress.ts'
import { makePlatformAdmin } from '../auth/makeAdmin.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { reinstateAccess, revokeAccess } from '../auth/revocation.ts'
import { findWorkspaceBySlug } from '../db/workspaceReads.ts'
import { invitation, platformAdmin, record, session, tag, user, workspace, workspaceInvitation, workspaceMember } from '../db/schema/index.ts'
import { seedWorkspaces } from '../db/seedWorkspaces.ts'
import { createWorkspaceService } from '../services/workspaces.ts'
import {
  auditEntriesAbout,
  auditEntriesBy,
  auditEntriesIn,
  auditEntriesMentioning,
  failAuditEntries,
  failAuditEntriesIn,
} from '../testing/audit.ts'
import type { StoredAuditEntry } from '../testing/audit.ts'
import { createTestApp, createTestAuth, FROM_COMMAND_LINE, signInWithGoogle, testAuthConfig, testClientIp, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

/**
 * Every L0 event, and every record write (VEL-526), writes exactly one audit
 * entry, with the right action, actor and surface, through the real code
 * path. A repeat that changes nothing writes nothing. A failed audit write
 * undoes the change it would record.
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

/** The one entry with this action. Fails when there are none, or several. */
function only(entries: readonly StoredAuditEntry[], action: string): StoredAuditEntry {
  const matching = entries.filter((entry) => entry.action === action)

  expect(matching, `entries with action ${action}`).toHaveLength(1)
  const [entry] = matching

  if (entry === undefined) {
    throw new Error(`No ${action} entry`)
  }

  return entry
}

function workspaceService() {
  return createWorkspaceService({
    db: database.db,
    changes: createTestAuth(database.db, silentLogger).workspaces,
    logger: silentLogger,
    allowedDomains: testAuthConfig.allowedDomains,
    now: () => new Date(),
  })
}

async function accountIdOf(email: string): Promise<string> {
  const [row] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))

  if (row === undefined) {
    throw new Error(`No account for ${email}`)
  }

  return row.id
}

/** An account written straight into the table, for the command-line tests. */
async function plainAccount(label: string): Promise<{ readonly id: string; readonly email: string }> {
  const created = { id: randomUUID(), email: uniqueEmail(label) }
  await database.db.insert(user).values({ ...created, name: label })
  return created
}

/**
 * Deletes a seeded workspace that holds no records, so `make seed` creates it
 * again. Its starter tags go first: `make seed` makes them too (decision 34),
 * and a workspace with tags cannot be deleted.
 */
async function deleteSeededWorkspace(slug: string): Promise<void> {
  const existing = await findWorkspaceBySlug(database.db, slug)

  if (existing !== null) {
    await database.db.delete(tag).where(eq(tag.workspaceId, existing.id))
  }

  await database.db.delete(workspace).where(eq(workspace.slug, slug))
}

async function roleOf(workspaceId: string, accountId: string): Promise<string | undefined> {
  const [row] = await database.db
    .select({ role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, accountId)))

  return row?.role
}

/**
 * The last seeded workspace. Tests write their records in workspaces of their
 * own, never a seeded one, so a delete there is not refused. In the fixture
 * instance this is South, which holds no records.
 */
function seededWorkspaceWithNoRecords(): SeedWorkspace {
  const seed = fixtureInstance.settings.seedWorkspaces.at(-1)

  if (seed === undefined) {
    throw new Error('These tests need a seeded workspace')
  }

  return seed
}

describe('sign-in', () => {
  it('records the account being created and the sign-in, once each, and only the sign-in after that', async () => {
    const email = uniqueEmail('first-sign-in')
    await createInvitation(database.db, { email, invitedBy: null })
    const app = createTestApp(database.db, silentLogger)
    const clientIp = testClientIp()
    // The same Google identity both times: a new `sub` would be a second Google account.
    const claims = workspaceClaims(email)

    await signInWithGoogle(app, claims, { clientIp })
    const accountId = await accountIdOf(email)
    const first = await auditEntriesBy(database.db, accountId)

    expect(only(first, 'auth.account_created')).toMatchObject({
      actorKind: 'account',
      actorEmail: email,
      surface: 'ui',
      workspaceId: null,
      targetType: 'account',
      targetId: accountId,
    })
    const signedIn = only(first, 'auth.signed_in')
    const [sessionRow] = await database.db.select().from(session).where(eq(session.userId, accountId))
    expect(signedIn).toMatchObject({
      actorKind: 'account',
      actorEmail: email,
      surface: 'ui',
      targetType: 'session',
      targetId: sessionRow?.id,
      ipAddress: sessionRow?.ipAddress ?? null,
      details: { userAgent: sessionRow?.userAgent ?? null },
    })

    expect((await signInWithGoogle(app, claims)).location.searchParams.get('error')).toBeNull()
    const second = await auditEntriesBy(database.db, accountId)

    expect(second.filter((entry) => entry.action === 'auth.signed_in')).toHaveLength(2)
    only(second, 'auth.account_created')
  })

  it('records a refused sign-in, with the address tried and no account', async () => {
    const email = uniqueEmail('refused')
    const clientIp = testClientIp()

    const attempt = await signInWithGoogle(createTestApp(database.db, silentLogger), workspaceClaims(email), { clientIp })

    expect(attempt.location.searchParams.get('error')).toBe('not_invited')
    expect(only(await auditEntriesMentioning(database.db, email), 'auth.sign_in_refused')).toMatchObject({
      actorKind: 'anonymous',
      actorAccountId: null,
      actorEmail: email,
      surface: 'ui',
      workspaceId: null,
      targetType: null,
      targetId: null,
      details: { reason: 'not_invited', hostedDomain: 'example.com' },
      // The same IP a session would record: the client's own x-forwarded-for until VEL-511.
      ipAddress: clientIp,
    })
  })

  it('records the sessions ended when a re-check finds access withdrawn', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'withdrawn')
    await database.db.delete(invitation).where(eq(invitation.email, person.email))

    expect((await app.request('/v1/session', { headers: { cookie: person.cookie } })).status).toBe(401)

    expect(only(await auditEntriesAbout(database.db, person.accountId), 'auth.sessions_ended')).toMatchObject({
      actorKind: 'account',
      actorAccountId: person.accountId,
      surface: 'ui',
      details: { reason: 'not_invited', sessions: 1 },
    })
  })
})

describe('the command line', () => {
  it('records `make invite` once, and a repeat not at all', async () => {
    const email = uniqueEmail('cli-invite')

    await inviteAddress(database.db, { email, allowedDomains: testAuthConfig.allowedDomains, ...FROM_COMMAND_LINE })
    await inviteAddress(database.db, { email, allowedDomains: testAuthConfig.allowedDomains, ...FROM_COMMAND_LINE })

    const created = only(await auditEntriesMentioning(database.db, email), 'invitation.created')
    expect(created).toMatchObject({
      actorKind: 'operator',
      actorAccountId: null,
      actorEmail: null,
      surface: 'cli',
      targetType: 'sign_in_invitation',
      targetId: (await findInvitation(database.db, email))?.id,
      details: { email },
    })
  })

  it('records `make revoke` and `make reinstate` once each', async () => {
    const email = uniqueEmail('cli-revoke')
    await inviteAddress(database.db, { email, allowedDomains: testAuthConfig.allowedDomains, ...FROM_COMMAND_LINE })

    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })
    await reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })
    await reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })

    const entries = await auditEntriesMentioning(database.db, email)
    expect(only(entries, 'invitation.revoked')).toMatchObject({ actorKind: 'operator', surface: 'cli', details: { email, sessionsEnded: 0 } })
    expect(only(entries, 'invitation.reinstated')).toMatchObject({ actorKind: 'operator', surface: 'cli', details: { email } })
    // The second revoke ended no session, so it changed nothing.
    expect(entries.filter((entry) => entry.action === 'auth.sessions_ended')).toHaveLength(0)
  })

  it('records `make admin` once, and a repeat not at all', async () => {
    const person = await plainAccount('cli-admin')

    await makePlatformAdmin(database.db, { email: person.email })
    await makePlatformAdmin(database.db, { email: person.email })

    expect(only(await auditEntriesAbout(database.db, person.id), 'platform_admin.granted')).toMatchObject({
      actorKind: 'operator',
      surface: 'cli',
      targetType: 'account',
      details: { email: person.email },
    })
  })

  it('records a workspace `make seed` creates, and a repeat not at all', async () => {
    // The test database outlives a run, so the seeded workspaces may already
    // exist. Remove one, so this run creates it.
    const missing = seededWorkspaceWithNoRecords()
    await deleteSeededWorkspace(missing.slug)

    await seedWorkspaces(database.db, fixtureInstance.settings.seedWorkspaces)
    const created = await findWorkspaceBySlug(database.db, missing.slug)
    const entries = await auditEntriesAbout(database.db, created?.id ?? '')

    expect(only(entries, 'workspace.created')).toMatchObject({
      actorKind: 'operator',
      surface: 'cli',
      workspaceId: created?.id,
      details: { slug: missing.slug, name: missing.name },
    })

    const ids = await Promise.all(fixtureInstance.settings.seedWorkspaces.map(async (seed) => (await findWorkspaceBySlug(database.db, seed.slug))?.id ?? ''))
    const before = await Promise.all(ids.map((id) => auditEntriesAbout(database.db, id)))
    await seedWorkspaces(database.db, fixtureInstance.settings.seedWorkspaces)
    const after = await Promise.all(ids.map((id) => auditEntriesAbout(database.db, id)))

    expect(after).toEqual(before)
  })

  it('records `make member` adding someone, and changing their role', async () => {
    const target = await createTestWorkspace(database.db, 'cli-member')
    const owner = await plainAccount('cli-member-owner')
    const person = await plainAccount('cli-member-person')
    const service = workspaceService()

    await service.grantRole({ email: owner.email, workspaceSlug: target.slug, role: 'owner', changeRole: false })
    await service.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'viewer', changeRole: false })
    await service.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'viewer', changeRole: false })
    await service.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'editor', changeRole: true })

    const entries = await auditEntriesAbout(database.db, person.id)
    expect(only(entries, 'workspace.member_added')).toMatchObject({
      actorKind: 'operator',
      surface: 'cli',
      workspaceId: target.id,
      details: { role: 'viewer' },
    })
    expect(only(entries, 'workspace.member_role_changed')).toMatchObject({
      actorKind: 'operator',
      surface: 'cli',
      workspaceId: target.id,
      details: { from: 'viewer', to: 'editor' },
    })
  })
})

interface Team {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly owner: SignedInPerson
  readonly viewer: SignedInPerson
}

const invitationBodySchema = z.object({ invitation: z.object({ id: z.string() }) })

async function team(label: string): Promise<Team> {
  const app = createTestApp(database.db, silentLogger)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const workspace = await createTestWorkspace(database.db, label)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')

  return { app, workspace, owner, viewer }
}

async function inviteThroughApi(t: Team, email: string): Promise<{ readonly status: number; readonly id: string }> {
  const response = await t.app.request(
    `/v1/workspaces/${t.workspace.slug}/invitations`,
    as(t.owner, { method: 'POST', body: { email, role: 'viewer' } }),
  )
  const body = invitationBodySchema.safeParse(await response.json())

  return { status: response.status, id: body.success ? body.data.invitation.id : '' }
}

describe('workspace changes through the API', () => {
  it('records an invitation, to the workspace and to sign in, once each, and a repeat not at all', async () => {
    const t = await team('api-invite')
    const email = uniqueEmail('api-invitee')

    const first = await inviteThroughApi(t, email)
    const again = await inviteThroughApi(t, email)

    expect([first.status, again.status]).toEqual([201, 200])
    const entries = await auditEntriesMentioning(database.db, email)
    expect(entries).toHaveLength(2)
    expect(only(entries, 'workspace.invitation_created')).toMatchObject({
      actorKind: 'account',
      actorAccountId: t.owner.accountId,
      actorEmail: t.owner.email,
      surface: 'ui',
      workspaceId: t.workspace.id,
      targetType: 'workspace_invitation',
      targetId: first.id,
      details: { email, role: 'viewer' },
    })
    expect(only(entries, 'invitation.created')).toMatchObject({
      actorAccountId: t.owner.accountId,
      surface: 'ui',
      workspaceId: null,
      details: { email },
    })
  })

  it('records a cancelled invitation, and the unused sign-in invitation removed with it', async () => {
    const t = await team('api-cancel')
    const email = uniqueEmail('api-cancelled')
    const invited = await inviteThroughApi(t, email)

    const response = await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}`, as(t.owner, { method: 'DELETE' }))

    expect(response.status).toBe(204)
    const entries = await auditEntriesMentioning(database.db, email)
    expect(only(entries, 'workspace.invitation_cancelled')).toMatchObject({
      actorAccountId: t.owner.accountId,
      surface: 'ui',
      targetId: invited.id,
      details: { email, reason: 'cancelled' },
    })
    expect(only(entries, 'invitation.removed')).toMatchObject({ actorAccountId: t.owner.accountId, details: { email } })
  })

  it('records an expired invitation cancelled so the address can be invited again', async () => {
    const t = await team('api-expired')
    const email = uniqueEmail('api-expired')
    const first = await inviteThroughApi(t, email)
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(workspaceInvitation.id, first.id))

    const second = await inviteThroughApi(t, email)

    expect(second.status).toBe(201)
    expect(only(await auditEntriesAbout(database.db, first.id), 'workspace.invitation_cancelled')).toMatchObject({
      details: { email, reason: 'expired' },
    })
  })

  it('records an invitation accepted by the person invited', async () => {
    const t = await team('api-accept')
    const email = uniqueEmail('api-accepter')
    const invited = await inviteThroughApi(t, email)
    const signIn = await signInWithGoogle(t.app, workspaceClaims(email))
    const accepter: SignedInPerson = { accountId: await accountIdOf(email), email, cookie: signIn.jar.header() }

    const response = await t.app.request(`/v1/invitations/${invited.id}/accept`, as(accepter, { method: 'POST' }))

    expect(response.status).toBe(200)
    expect(only(await auditEntriesAbout(database.db, invited.id), 'workspace.invitation_accepted')).toMatchObject({
      actorKind: 'account',
      actorAccountId: accepter.accountId,
      actorEmail: email,
      surface: 'ui',
      workspaceId: t.workspace.id,
      details: { role: 'viewer' },
    })
  })

  it('records a role change and a removal', async () => {
    const t = await team('api-members')
    const member = `/v1/workspaces/${t.workspace.slug}/members/${t.viewer.accountId}`

    expect((await t.app.request(member, as(t.owner, { method: 'PUT', body: { role: 'editor' } }))).status).toBe(204)
    // The same role again changes nothing.
    expect((await t.app.request(member, as(t.owner, { method: 'PUT', body: { role: 'editor' } }))).status).toBe(204)
    expect((await t.app.request(member, as(t.owner, { method: 'DELETE' }))).status).toBe(204)

    const entries = (await auditEntriesAbout(database.db, t.viewer.accountId)).filter((entry) => entry.workspaceId === t.workspace.id)
    expect(only(entries, 'workspace.member_role_changed')).toMatchObject({
      actorAccountId: t.owner.accountId,
      surface: 'ui',
      details: { from: 'viewer', to: 'editor' },
    })
    expect(only(entries, 'workspace.member_removed')).toMatchObject({ actorAccountId: t.owner.accountId, details: { role: 'editor' } })
    expect(entries).toHaveLength(2)
  })
})

describe('resending and declining invitations through the API', () => {
  it('records a resend as the old invitation cancelled and a new one created, once each', async () => {
    const t = await team('api-resend')
    const email = uniqueEmail('api-resent')
    const invited = await inviteThroughApi(t, email)

    const response = await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}/resend`, as(t.owner, { method: 'POST' }))

    expect(response.status).toBe(201)
    const replacement = invitationBodySchema.parse(await response.json()).invitation.id
    const entries = (await auditEntriesMentioning(database.db, email)).filter((entry) => entry.workspaceId === t.workspace.id)
    expect(entries).toHaveLength(3)
    expect(only(entries, 'workspace.invitation_cancelled')).toMatchObject({
      actorAccountId: t.owner.accountId,
      surface: 'ui',
      targetId: invited.id,
      details: { email, reason: 'resent' },
    })
    expect(entries.filter((entry) => entry.action === 'workspace.invitation_created').map((entry) => entry.targetId)).toEqual([invited.id, replacement])
  })

  it('records an invitation declined by the person invited', async () => {
    const t = await team('api-decline')
    const email = uniqueEmail('api-decliner')
    const invited = await inviteThroughApi(t, email)
    const signIn = await signInWithGoogle(t.app, workspaceClaims(email))
    const decliner: SignedInPerson = { accountId: await accountIdOf(email), email, cookie: signIn.jar.header() }

    expect((await t.app.request(`/v1/invitations/${invited.id}/decline`, as(decliner, { method: 'POST' }))).status).toBe(204)

    expect(only(await auditEntriesAbout(database.db, invited.id), 'workspace.invitation_declined')).toMatchObject({
      actorKind: 'account',
      actorAccountId: decliner.accountId,
      actorEmail: email,
      surface: 'ui',
      workspaceId: t.workspace.id,
      targetType: 'workspace_invitation',
      details: { email, role: 'viewer' },
    })
  })
})

describe('a change and its audit entry commit together', () => {
  it('undoes a resend, cancellation included, when the new invitation’s entry cannot be written', async () => {
    const t = await team('rollback-resend')
    const email = uniqueEmail('rollback-resent')
    const invited = await inviteThroughApi(t, email)
    const restore = await failAuditEntries(database.db, { action: 'workspace.invitation_created', email })

    try {
      expect((await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}/resend`, as(t.owner, { method: 'POST' }))).status).toBe(500)
    } finally {
      await restore()
    }

    const rows = await database.db.select({ id: workspaceInvitation.id, status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.workspaceId, t.workspace.id))
    expect(rows).toEqual([{ id: invited.id, status: 'pending' }])
    expect((await auditEntriesAbout(database.db, invited.id)).filter((entry) => entry.action === 'workspace.invitation_cancelled')).toEqual([])
    // Once the audit log works again, the same resend goes through.
    expect((await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}/resend`, as(t.owner, { method: 'POST' }))).status).toBe(201)
  })

  it('undoes declining an invitation when its entry cannot be written', async () => {
    const t = await team('rollback-decline')
    const email = uniqueEmail('rollback-decliner')
    const invited = await inviteThroughApi(t, email)
    const signIn = await signInWithGoogle(t.app, workspaceClaims(email))
    const decliner: SignedInPerson = { accountId: await accountIdOf(email), email, cookie: signIn.jar.header() }
    const restore = await failAuditEntries(database.db, { action: 'workspace.invitation_declined', targetId: invited.id })

    try {
      expect((await t.app.request(`/v1/invitations/${invited.id}/decline`, as(decliner, { method: 'POST' }))).status).toBe(500)
    } finally {
      await restore()
    }

    const [row] = await database.db.select({ status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invited.id))
    expect(row?.status).toBe('pending')
  })

  it('undoes a role change made through the plugin when its entry cannot be written', async () => {
    const t = await team('rollback-plugin')
    const restore = await failAuditEntriesIn(database.db, t.workspace.id)

    try {
      const response = await t.app.request(
        `/v1/workspaces/${t.workspace.slug}/members/${t.viewer.accountId}`,
        as(t.owner, { method: 'PUT', body: { role: 'editor' } }),
      )

      expect(response.status).toBe(500)
    } finally {
      await restore()
    }

    expect(await roleOf(t.workspace.id, t.viewer.accountId)).toBe('viewer')
    expect(await auditEntriesIn(database.db, t.workspace.id)).toEqual([])
  })

  it('undoes a workspace invitation made through the plugin when its entry cannot be written', async () => {
    const t = await team('rollback-invite')
    const restore = await failAuditEntriesIn(database.db, t.workspace.id)

    try {
      expect((await inviteThroughApi(t, uniqueEmail('rollback-invitee'))).status).toBe(500)
    } finally {
      await restore()
    }

    expect(await database.db.select().from(workspaceInvitation).where(eq(workspaceInvitation.workspaceId, t.workspace.id))).toEqual([])
  })

  it('undoes a role change from the command line when its entry cannot be written', async () => {
    const target = await createTestWorkspace(database.db, 'rollback-cli')
    const owner = await plainAccount('rollback-cli-owner')
    const person = await plainAccount('rollback-cli-person')
    await addMembership(database.db, target.id, owner.id, 'owner')
    await addMembership(database.db, target.id, person.id, 'viewer')
    const restore = await failAuditEntriesIn(database.db, target.id)

    try {
      await expect(
        workspaceService().grantRole({ email: person.email, workspaceSlug: target.slug, role: 'editor', changeRole: true }),
      ).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await roleOf(target.id, person.id)).toBe('viewer')
  })

  it('leaves no entry when the owner rule refuses the change at commit', async () => {
    const target = await createTestWorkspace(database.db, 'rollback-owner')
    const owner = await plainAccount('rollback-owner-only')
    const newcomer = await plainAccount('rollback-owner-newcomer')
    await addMembership(database.db, target.id, owner.id, 'owner')
    const empty = await createTestWorkspace(database.db, 'rollback-owner-empty')
    const service = workspaceService()

    // Lumen's own write: demoting the only owner.
    const demoted = await service.grantRole({ email: owner.email, workspaceSlug: target.slug, role: 'viewer', changeRole: true })
    // The plugin's write: a first member who is not an owner.
    const added = await service.grantRole({ email: newcomer.email, workspaceSlug: empty.slug, role: 'editor', changeRole: false })

    expect(demoted.kind).toBe('last_owner')
    expect(added.kind).toBe('last_owner')
    expect(await roleOf(target.id, owner.id)).toBe('owner')
    expect(await auditEntriesIn(database.db, target.id)).toEqual([])
    expect(await auditEntriesIn(database.db, empty.id)).toEqual([])
  })

  it('undoes accepting an invitation, membership included, when its entry cannot be written', async () => {
    // Accepting opens its own nested runWithTransaction in the plugin, which joins Lumen's.
    const t = await team('rollback-accept')
    const email = uniqueEmail('rollback-accepter')
    const invited = await inviteThroughApi(t, email)
    const signIn = await signInWithGoogle(t.app, workspaceClaims(email))
    const accepter: SignedInPerson = { accountId: await accountIdOf(email), email, cookie: signIn.jar.header() }
    const restore = await failAuditEntries(database.db, { action: 'workspace.invitation_accepted', targetId: invited.id })

    try {
      expect((await t.app.request(`/v1/invitations/${invited.id}/accept`, as(accepter, { method: 'POST' }))).status).toBe(500)
    } finally {
      await restore()
    }

    const [row] = await database.db.select({ status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invited.id))
    expect(row?.status).toBe('pending')
    expect(await roleOf(t.workspace.id, accepter.accountId)).toBeUndefined()
    // Still acceptable once the audit log works again.
    expect((await t.app.request(`/v1/invitations/${invited.id}/accept`, as(accepter, { method: 'POST' }))).status).toBe(200)
  })

  it('undoes removing a member when its entry cannot be written', async () => {
    const t = await team('rollback-remove')
    const restore = await failAuditEntriesIn(database.db, t.workspace.id)

    try {
      const response = await t.app.request(`/v1/workspaces/${t.workspace.slug}/members/${t.viewer.accountId}`, as(t.owner, { method: 'DELETE' }))
      expect(response.status).toBe(500)
    } finally {
      await restore()
    }

    expect(await roleOf(t.workspace.id, t.viewer.accountId)).toBe('viewer')
  })

  it('undoes cancelling an invitation when its entry cannot be written', async () => {
    const t = await team('rollback-cancel')
    const email = uniqueEmail('rollback-cancelled')
    const invited = await inviteThroughApi(t, email)
    const restore = await failAuditEntries(database.db, { action: 'workspace.invitation_cancelled', targetId: invited.id })

    try {
      const response = await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}`, as(t.owner, { method: 'DELETE' }))
      expect(response.status).toBe(500)
    } finally {
      await restore()
    }

    const [row] = await database.db.select({ status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invited.id))
    expect(row?.status).toBe('pending')
    expect(await findInvitation(database.db, email)).not.toBeNull()
  })

  it('keeps the unused sign-in invitation when the entry for removing it cannot be written', async () => {
    const t = await team('rollback-unused')
    const email = uniqueEmail('rollback-unused')
    const invited = await inviteThroughApi(t, email)
    const restore = await failAuditEntries(database.db, { action: 'invitation.removed', email })

    try {
      const response = await t.app.request(`/v1/workspaces/${t.workspace.slug}/invitations/${invited.id}`, as(t.owner, { method: 'DELETE' }))
      // The workspace invitation is cancelled in its own transaction, which committed first.
      expect(response.status).toBe(500)
    } finally {
      await restore()
    }

    expect(await findInvitation(database.db, email)).not.toBeNull()
    expect((await auditEntriesMentioning(database.db, email)).filter((entry) => entry.action === 'invitation.removed')).toEqual([])
  })

  it('undoes `make member` adding someone when its entry cannot be written', async () => {
    const target = await createTestWorkspace(database.db, 'rollback-add')
    const owner = await plainAccount('rollback-add-owner')
    const restore = await failAuditEntriesIn(database.db, target.id)

    try {
      await expect(workspaceService().grantRole({ email: owner.email, workspaceSlug: target.slug, role: 'owner', changeRole: false })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await roleOf(target.id, owner.id)).toBeUndefined()
  })

  it('undoes `make invite` when its entry cannot be written', async () => {
    const email = uniqueEmail('rollback-cli-invite')
    const restore = await failAuditEntries(database.db, { action: 'invitation.created', email })

    try {
      await expect(inviteAddress(database.db, { email, allowedDomains: testAuthConfig.allowedDomains, ...FROM_COMMAND_LINE })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await findInvitation(database.db, email)).toBeNull()
  })

  it('undoes `make revoke`, sessions included, when its entry cannot be written', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'rollback-revoke')
    const restore = await failAuditEntries(database.db, { action: 'invitation.revoked', email: person.email })

    try {
      await expect(revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: person.email, now: new Date(), ...FROM_COMMAND_LINE })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect((await findInvitation(database.db, person.email))?.revokedAt).toBeNull()
    expect(await database.db.select().from(session).where(eq(session.userId, person.accountId))).toHaveLength(1)
    expect((await app.request('/v1/session', { headers: { cookie: person.cookie } })).status).toBe(200)
  })

  it('undoes `make reinstate` when its entry cannot be written', async () => {
    const email = uniqueEmail('rollback-reinstate')
    await inviteAddress(database.db, { email, allowedDomains: testAuthConfig.allowedDomains, ...FROM_COMMAND_LINE })
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })
    const restore = await failAuditEntries(database.db, { action: 'invitation.reinstated', email })

    try {
      await expect(reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect((await findInvitation(database.db, email))?.revokedAt).toBeInstanceOf(Date)
  })

  it('undoes `make admin` when its entry cannot be written', async () => {
    const person = await plainAccount('rollback-admin')
    const restore = await failAuditEntries(database.db, { action: 'platform_admin.granted', targetId: person.id })

    try {
      await expect(makePlatformAdmin(database.db, { email: person.email })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await database.db.select().from(platformAdmin).where(eq(platformAdmin.accountId, person.id))).toEqual([])
  })

  it('undoes `make seed` creating a workspace when its entry cannot be written', async () => {
    const missing = seededWorkspaceWithNoRecords()
    await deleteSeededWorkspace(missing.slug)
    const restore = await failAuditEntries(database.db, { action: 'workspace.created' })

    try {
      await expect(seedWorkspaces(database.db, fixtureInstance.settings.seedWorkspaces)).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await findWorkspaceBySlug(database.db, missing.slug)).toBeNull()
    // Put it back for the rest of the suite.
    await seedWorkspaces(database.db, fixtureInstance.settings.seedWorkspaces)
  })

  it('keeps the sessions when the entry for ending them after a failed re-check cannot be written', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'rollback-ended')
    await database.db.delete(invitation).where(eq(invitation.email, person.email))
    const restore = await failAuditEntries(database.db, { action: 'auth.sessions_ended', targetId: person.accountId })

    try {
      expect((await app.request('/v1/session', { headers: { cookie: person.cookie } })).status).toBe(500)
    } finally {
      await restore()
    }

    expect(await database.db.select().from(session).where(eq(session.userId, person.accountId))).toHaveLength(1)
    // Once the audit log works again, the next request ends them and records it.
    expect((await app.request('/v1/session', { headers: { cookie: person.cookie } })).status).toBe(401)
    only(await auditEntriesAbout(database.db, person.accountId), 'auth.sessions_ended')
  })

  it('writes no sign-in invitation for a workspace invitation when its entry cannot be written', async () => {
    const t = await team('rollback-sign-in-invite')
    const email = uniqueEmail('rollback-sign-in-invitee')
    const restore = await failAuditEntries(database.db, { action: 'invitation.created', email })

    try {
      // The workspace invitation commits in its own transaction first.
      expect((await inviteThroughApi(t, email)).status).toBe(500)
    } finally {
      await restore()
    }

    expect(await findInvitation(database.db, email)).toBeNull()
    // A retry finds the pending workspace invitation and writes the sign-in invitation (services/workspaces.ts, invite).
    expect((await inviteThroughApi(t, email)).status).toBe(200)
    expect(await findInvitation(database.db, email)).not.toBeNull()
    only(await auditEntriesMentioning(database.db, email), 'invitation.created')
  })
})

describe('record writes through the service (VEL-526)', () => {
  async function storedRow(id: string) {
    const [row] = await database.db.select().from(record).where(eq(record.id, id))
    return row
  }

  it('writes exactly one entry per write, with the action, target, workspace and flat details', async () => {
    const t = await createRecordTeam(database.db, 'audit')
    const records = testRecordService(database.db)
    const admin = await recordCaller(database.db, 'audit-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Audited title' })))
    okValue(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2' } }))
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))
    okValue(await records.restore(t.editor, t.workspace.slug, created.id, { expectedRevision: 3 }))
    okValue(await records.revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 4, toRevision: 1 }))
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 5 }))
    expect(await records.hardDelete(admin, created.id, { expectedRevision: 6 })).toEqual({ kind: 'ok', value: null })

    const entries = await auditEntriesAbout(database.db, created.id)

    expect(entries.map((entry) => [entry.action, z.object({ revision: z.number() }).parse(entry.details).revision])).toEqual([
      ['record.created', 1],
      ['record.updated', 2],
      ['record.archived', 3],
      ['record.restored', 4],
      ['record.reverted', 5],
      ['record.archived', 6],
      ['record.deleted', 6],
    ])

    for (const entry of entries) {
      expect(entry).toMatchObject({ targetType: 'record', workspaceId: t.workspace.id, surface: 'api', actorKind: 'account' })
      // No title and no slug, which is made from the title (services/records.ts, auditEntryFor).
      // A hard delete also counts the links it removed: this record had none (ADR-0008).
      // A revert names the revision it restored (ADR-0013).
      const links = entry.action === 'record.deleted' ? { links: 0 } : {}
      const revertedFrom = entry.action === 'record.reverted' ? { revertedFrom: 1 } : {}
      expect(entry.details).toEqual({ type: 'test_note', revision: expect.any(Number), ...links, ...revertedFrom })
    }

    expect(entries.at(-1)?.actorAccountId).toBe(admin.actor.account.id)
    expect(entries[0]?.actorAccountId).toBe(t.editor.actor.account.id)
  })

  async function failingFor(action: string, workspaceId: string, write: () => Promise<unknown>): Promise<void> {
    const restore = await failAuditEntries(database.db, { action, workspaceId })

    try {
      // Drizzle wraps the database's error, which is the cause.
      await expect(write()).rejects.toMatchObject({ cause: { message: 'test: audit entry refused' } })
    } finally {
      await restore()
    }
  }

  it('undoes each kind of write when its entry cannot be written', async () => {
    const t = await createRecordTeam(database.db, 'audit-rollback')
    const records = testRecordService(database.db)
    const admin = await recordCaller(database.db, 'rollback-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)

    await failingFor('record.created', t.workspace.id, () => records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'rolled-back' })))
    expect(okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note' })).records).toEqual([])

    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    await failingFor('record.updated', t.workspace.id, () =>
      records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'lost' } }),
    )
    expect(await storedRow(created.id)).toMatchObject({ revision: 1, body: created.body })

    await failingFor('record.archived', t.workspace.id, () => records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    expect(await storedRow(created.id)).toMatchObject({ revision: 1, archivedAt: null })

    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    await failingFor('record.restored', t.workspace.id, () => records.restore(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))
    expect((await storedRow(created.id))?.revision).toBe(2)
    expect((await storedRow(created.id))?.archivedAt).toBeInstanceOf(Date)

    const reverting = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Reverting' })))
    okValue(await records.update(t.editor, t.workspace.slug, reverting.id, { expectedRevision: 1, changes: { body: 'v2' } }))
    await failingFor('record.reverted', t.workspace.id, () => records.revert(t.editor, t.workspace.slug, reverting.id, { expectedRevision: 2, toRevision: 1 }))
    expect(await storedRow(reverting.id)).toMatchObject({ revision: 2, body: 'v2' })

    await failingFor('record.deleted', t.workspace.id, () => records.hardDelete(admin, created.id, { expectedRevision: 2 }))
    expect(await storedRow(created.id)).toBeDefined()

    expect((await auditEntriesAbout(database.db, created.id)).map((entry) => entry.action)).toEqual(['record.created', 'record.archived'])
  })
})
