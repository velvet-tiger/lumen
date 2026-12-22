import { asc, eq, inArray, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createInvitation, findInvitation as findSignInInvitation } from '../auth/invitations.ts'
import { revokeAccess } from '../auth/revocation.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { invitation, platformAdmin, session, user, workspace, workspaceMember } from '../db/schema/index.ts'
import { auditEntriesAbout, auditEntriesMentioning, failAuditEntries } from '../testing/audit.ts'
import type { StoredAuditEntry } from '../testing/audit.ts'
import { createTestApp, signInWithGoogle, testAuthConfig, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

/**
 * The platform admin routes (ADR-0005), against real Postgres, through the
 * real routes, services and plugin. Each change writes exactly one matching
 * audit entry, and a failed entry undoes the change.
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

interface World {
  readonly app: Hono
  readonly admin: SignedInPerson
  /** Owner of `workspace`, not a platform admin. */
  readonly owner: SignedInPerson
  /** Signed in, and in no workspace. */
  readonly loner: SignedInPerson
  readonly workspace: TestWorkspace
}

async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger)
  const admin = await signInPerson(database.db, app, `${label}-admin`)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const loner = await signInPerson(database.db, app, `${label}-loner`)
  const workspace = await createTestWorkspace(database.db, label)
  await grantPlatformAdmin(database.db, admin.accountId)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')

  return { app, admin, owner, loner, workspace }
}

/** A slug no other test uses. */
function freshSlug(label: string): string {
  return `${label}-${crypto.randomUUID()}`
}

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

async function membersOf(workspaceId: string): Promise<readonly (readonly [string, string])[]> {
  const rows = await database.db
    .select({ accountId: workspaceMember.userId, role: workspaceMember.role })
    .from(workspaceMember)
    .where(eq(workspaceMember.workspaceId, workspaceId))
    .orderBy(asc(workspaceMember.userId))

  return rows.map((row) => [row.accountId, row.role] as const)
}

async function workspaceBySlug(slug: string) {
  const [row] = await database.db.select().from(workspace).where(eq(workspace.slug, slug))
  return row
}

/** Every admin route, with a body each would accept from an admin. */
function everyAdminRoute(w: World) {
  return [
    { path: '/v1/admin/workspaces', method: 'GET' },
    { path: '/v1/admin/workspaces', method: 'POST', body: { slug: freshSlug('route'), name: 'Route' } },
    { path: `/v1/admin/workspaces/${w.workspace.slug}`, method: 'GET' },
    { path: `/v1/admin/workspaces/${w.workspace.slug}`, method: 'PATCH', body: { name: 'Renamed' } },
    { path: `/v1/admin/workspaces/${w.workspace.slug}/members/${w.loner.accountId}`, method: 'PUT', body: { role: 'viewer' } },
    { path: '/v1/admin/accounts', method: 'GET' },
    { path: '/v1/admin/accounts/invite', method: 'POST', body: { email: uniqueEmail('route') } },
    { path: '/v1/admin/accounts/revoke', method: 'POST', body: { email: w.loner.email } },
    { path: '/v1/admin/accounts/reinstate', method: 'POST', body: { email: w.loner.email } },
    { path: `/v1/admin/workspaces/${w.workspace.slug}/records/no-such-record/revisions/1/redact`, method: 'POST', body: { reason: 'secret' } },
  ] as const
}

/** Everything the admin routes could change, to show a request changed nothing. */
async function snapshot(w: World) {
  return {
    workspaces: await database.db.select().from(workspace).where(eq(workspace.id, w.workspace.id)),
    members: await membersOf(w.workspace.id),
    loner: await findSignInInvitation(database.db, w.loner.email),
    sessions: await database.db.select({ id: session.id }).from(session).where(eq(session.userId, w.loner.accountId)),
  }
}

describe('admin routes for anyone who is not a platform admin', () => {
  it('answer 401 without a session', async () => {
    const w = await world('admin-signed-out')

    for (const route of everyAdminRoute(w)) {
      const response = await w.app.request(route.path, { method: route.method })

      expect(response.status, `${route.method} ${route.path}`).toBe(401)
    }
  })

  it('answer 404 to a workspace owner and to someone in no workspace, and change nothing', async () => {
    const w = await world('admin-refused')
    const before = await snapshot(w)

    for (const person of [w.owner, w.loner]) {
      for (const route of everyAdminRoute(w)) {
        const response = await w.app.request(route.path, as(person, route))

        expect(response.status, `${route.method} ${route.path}`).toBe(404)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ error: 'not_found' })
      }
    }

    expect(await snapshot(w)).toEqual(before)
  })

  it('answer 404 before reading the body or checking the Origin', async () => {
    const w = await world('admin-refused-early')

    const badBody = await w.app.request('/v1/admin/workspaces', {
      method: 'POST',
      headers: { cookie: w.owner.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
      body: '{not json',
    })
    const foreignOrigin = await w.app.request('/v1/admin/accounts/invite', {
      method: 'POST',
      headers: { cookie: w.owner.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail('evil') }),
    })

    expect(badBody.status).toBe(404)
    expect(foreignOrigin.status).toBe(404)
  })
})

describe('admin requests the routes refuse plainly', () => {
  it('refuses a change from another origin', async () => {
    const w = await world('admin-origin')

    const response = await w.app.request('/v1/admin/accounts/invite', {
      method: 'POST',
      headers: { cookie: w.admin.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail('evil') }),
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })

  it('answers 400 to a body that is not JSON or does not match', async () => {
    const w = await world('admin-bad-body')

    for (const body of [{ slug: 'x' }, { slug: 'x', name: 'X', extra: true }, { name: 'only' }]) {
      const response = await w.app.request('/v1/admin/workspaces', as(w.admin, { method: 'POST', body }))

      expect(response.status, JSON.stringify(body)).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })
})

describe('workspaces, for a platform admin', () => {
  it('lists every workspace with its member count, whether or not the admin is a member', async () => {
    const w = await world('admin-list')

    const response = await w.app.request('/v1/admin/workspaces', as(w.admin))
    const body = z.object({ workspaces: z.array(z.object({ slug: z.string(), memberCount: z.number() })) }).parse(await response.json())

    expect(response.status).toBe(200)
    expect(body.workspaces.find((candidate) => candidate.slug === w.workspace.slug)).toMatchObject({ memberCount: 1 })
  })

  it('shows one workspace’s name, members and pending invitations', async () => {
    const w = await world('admin-detail')
    const invitee = uniqueEmail('admin-detail-invitee')
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner, { method: 'POST', body: { email: invitee, role: 'editor' } }))).status).toBe(201)

    const response = await w.app.request(`/v1/admin/workspaces/${w.workspace.slug}`, as(w.admin))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      workspace: { id: w.workspace.id, slug: w.workspace.slug, name: w.workspace.name },
      members: [{ accountId: w.owner.accountId, email: w.owner.email, role: 'owner' }],
      invitations: [{ email: invitee, role: 'editor' }],
    })
    expect((await w.app.request('/v1/admin/workspaces/no-such-workspace', as(w.admin))).status).toBe(404)
  })

  it('still gives the admin no access to the workspace itself', async () => {
    const w = await world('admin-no-content')

    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(w.admin))).status).toBe(404)
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/members`, as(w.admin))).status).toBe(404)
  })

  it('creates a workspace with the admin as its owner, and records both, once each', async () => {
    const w = await world('admin-create')
    const slug = freshSlug('created')

    const response = await w.app.request('/v1/admin/workspaces', as(w.admin, { method: 'POST', body: { slug, name: '  Created  ' } }))

    expect(response.status).toBe(201)
    const created = await workspaceBySlug(slug)
    expect(await response.json()).toEqual({ workspace: { id: created?.id, slug, name: 'Created' } })
    expect(await membersOf(created?.id ?? '')).toEqual([[w.admin.accountId, 'owner']])

    expect(only(await auditEntriesAbout(database.db, created?.id ?? ''), 'workspace.created')).toMatchObject({
      actorKind: 'account',
      actorAccountId: w.admin.accountId,
      surface: 'ui',
      workspaceId: created?.id,
      details: { slug, name: 'Created' },
    })
    expect(only(await auditEntriesAbout(database.db, w.admin.accountId), 'workspace.member_added')).toMatchObject({
      actorAccountId: w.admin.accountId,
      workspaceId: created?.id,
      details: { role: 'owner' },
    })

    // The session now lists it, so the admin can open it.
    const sessionBody = z.object({ workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), role: z.string() })) }).parse(
      await (await w.app.request('/v1/session', as(w.admin))).json(),
    )
    expect(sessionBody.workspaces).toContainEqual({ id: created?.id, slug, name: 'Created', role: 'owner' })
  })

  it('makes another account the first owner when asked', async () => {
    const w = await world('admin-create-other')
    const slug = freshSlug('for-loner')

    const response = await w.app.request(
      '/v1/admin/workspaces',
      as(w.admin, { method: 'POST', body: { slug, name: 'For loner', ownerAccountId: w.loner.accountId } }),
    )

    expect(response.status).toBe(201)
    expect(await membersOf((await workspaceBySlug(slug))?.id ?? '')).toEqual([[w.loner.accountId, 'owner']])
  })

  it('refuses a taken slug, a bad slug, a blank name and an unknown owner, and leaves nothing behind', async () => {
    const w = await world('admin-create-refused')
    const post = (body: object) => w.app.request('/v1/admin/workspaces', as(w.admin, { method: 'POST', body }))

    const taken = await post({ slug: w.workspace.slug, name: 'Another' })
    expect(taken.status).toBe(409)
    expect(await taken.json()).toEqual({ error: 'slug_taken' })
    // The same name does not help when the workspace already has members.
    expect((await post({ slug: w.workspace.slug, name: w.workspace.name })).status).toBe(409)

    for (const slug of ['Has-Capitals', 'two--hyphens', '-leading', 'spa ce']) {
      const response = await post({ slug, name: 'Bad slug' })
      expect(response.status, slug).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_slug' })
    }

    const blank = await post({ slug: freshSlug('blank'), name: '   ' })
    expect(blank.status).toBe(400)
    expect(await blank.json()).toEqual({ error: 'invalid_name' })

    const orphanSlug = freshSlug('orphan')
    const unknown = await post({ slug: orphanSlug, name: 'Orphan', ownerAccountId: 'no-such-account' })
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({ error: 'unknown_account' })
    expect(await workspaceBySlug(orphanSlug)).toBeUndefined()
  })

  it('renames a workspace once, and the same name again records nothing', async () => {
    const w = await world('admin-rename')
    const path = `/v1/admin/workspaces/${w.workspace.slug}`

    const renamed = await w.app.request(path, as(w.admin, { method: 'PATCH', body: { name: 'New name' } }))
    const again = await w.app.request(path, as(w.admin, { method: 'PATCH', body: { name: 'New name' } }))

    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toEqual({ workspace: { id: w.workspace.id, slug: w.workspace.slug, name: 'New name' } })
    expect(again.status).toBe(200)
    expect((await workspaceBySlug(w.workspace.slug))?.name).toBe('New name')
    expect(only(await auditEntriesAbout(database.db, w.workspace.id), 'workspace.renamed')).toMatchObject({
      actorAccountId: w.admin.accountId,
      surface: 'ui',
      workspaceId: w.workspace.id,
      details: { from: w.workspace.name, to: 'New name' },
    })

    expect((await w.app.request('/v1/admin/workspaces/no-such-workspace', as(w.admin, { method: 'PATCH', body: { name: 'X' } }))).status).toBe(404)
    const blank = await w.app.request(path, as(w.admin, { method: 'PATCH', body: { name: ' ' } }))
    expect(blank.status).toBe(400)
    expect(await blank.json()).toEqual({ error: 'invalid_name' })
  })
})

describe('members, for a platform admin', () => {
  it('adds an account, promotes it to owner, and records each change once', async () => {
    const w = await world('admin-members')
    const path = `/v1/admin/workspaces/${w.workspace.slug}/members/${w.loner.accountId}`

    const added = await w.app.request(path, as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))
    expect(added.status).toBe(201)
    expect(await added.json()).toEqual({ result: 'added', role: 'viewer' })

    const same = await w.app.request(path, as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))
    expect(same.status).toBe(200)
    expect(await same.json()).toEqual({ result: 'unchanged', role: 'viewer' })

    const promoted = await w.app.request(path, as(w.admin, { method: 'PUT', body: { role: 'owner' } }))
    expect(promoted.status).toBe(200)
    expect(await promoted.json()).toEqual({ result: 'changed', role: 'owner' })

    const entries = (await auditEntriesAbout(database.db, w.loner.accountId)).filter((entry) => entry.workspaceId === w.workspace.id)
    expect(entries).toHaveLength(2)
    expect(only(entries, 'workspace.member_added')).toMatchObject({ actorAccountId: w.admin.accountId, surface: 'ui', details: { role: 'viewer' } })
    expect(only(entries, 'workspace.member_role_changed')).toMatchObject({
      actorAccountId: w.admin.accountId,
      details: { from: 'viewer', to: 'owner' },
    })
  })

  it('never leaves a workspace without an owner', async () => {
    const w = await world('admin-last-owner')
    const empty = await createTestWorkspace(database.db, 'admin-last-owner-empty')

    const demoted = await w.app.request(`/v1/admin/workspaces/${w.workspace.slug}/members/${w.owner.accountId}`, as(w.admin, { method: 'PUT', body: { role: 'editor' } }))
    expect(demoted.status).toBe(409)
    expect(await demoted.json()).toEqual({ error: 'last_owner' })
    expect(await membersOf(w.workspace.id)).toEqual([[w.owner.accountId, 'owner']])

    const firstNotOwner = await w.app.request(`/v1/admin/workspaces/${empty.slug}/members/${w.loner.accountId}`, as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))
    expect(firstNotOwner.status).toBe(409)
    expect(await firstNotOwner.json()).toEqual({ error: 'last_owner' })
    expect(await membersOf(empty.id)).toEqual([])
  })

  it('refuses an unknown workspace or account', async () => {
    const w = await world('admin-members-missing')

    expect((await w.app.request(`/v1/admin/workspaces/no-such-workspace/members/${w.loner.accountId}`, as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))).status).toBe(404)
    const unknown = await w.app.request(`/v1/admin/workspaces/${w.workspace.slug}/members/no-such-account`, as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({ error: 'unknown_account' })
  })
})

const accountsSchema = z.object({
  accounts: z.array(z.object({ id: z.string(), email: z.string(), platformAdmin: z.boolean(), access: z.string() })),
  invitations: z.array(z.object({ email: z.string(), state: z.string() })),
})

describe('accounts, for a platform admin', () => {
  it('lists accounts with their access and admin flag, and addresses invited but not signed in', async () => {
    const w = await world('admin-accounts')
    const pending = uniqueEmail('admin-accounts-pending')
    await createInvitation(database.db, { email: pending, invitedBy: null })
    expect((await w.app.request('/v1/admin/accounts/revoke', as(w.admin, { method: 'POST', body: { email: w.loner.email } }))).status).toBe(200)

    const body = accountsSchema.parse(await (await w.app.request('/v1/admin/accounts', as(w.admin))).json())

    expect(body.accounts.find((row) => row.id === w.admin.accountId)).toMatchObject({ platformAdmin: true, access: 'signed_in' })
    expect(body.accounts.find((row) => row.id === w.owner.accountId)).toMatchObject({ platformAdmin: false, access: 'signed_in' })
    expect(body.accounts.find((row) => row.id === w.loner.accountId)).toMatchObject({ access: 'revoked' })
    expect(body.invitations.find((row) => row.email === pending)).toEqual(expect.objectContaining({ state: 'invited' }))
    expect(body.invitations.some((row) => row.email === w.owner.email)).toBe(false)
  })

  it('invites an address to sign in once, as the admin, and a repeat changes nothing', async () => {
    const w = await world('admin-invite')
    const email = uniqueEmail('admin-invitee')
    const invite = (address: string) => w.app.request('/v1/admin/accounts/invite', as(w.admin, { method: 'POST', body: { email: address } }))

    const first = await invite(email.toUpperCase())
    const again = await invite(email)

    expect(first.status).toBe(201)
    expect(await first.json()).toEqual({ email })
    expect(again.status).toBe(200)
    expect((await findSignInInvitation(database.db, email))?.invitedBy).toBe(w.admin.accountId)
    expect(only(await auditEntriesMentioning(database.db, email), 'invitation.created')).toMatchObject({
      actorKind: 'account',
      actorAccountId: w.admin.accountId,
      surface: 'ui',
      details: { email },
    })

    const outside = await invite(uniqueEmail('outside', 'example.net'))
    expect(outside.status).toBe(422)
    expect(await outside.json()).toEqual({ error: 'domain_not_allowed' })
    const invalid = await invite('not-an-address')
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ error: 'invalid_email' })
  })

  it('revokes access, ending sessions, and reinstates it, recording each once', async () => {
    const w = await world('admin-revoke')
    const revoke = () => w.app.request('/v1/admin/accounts/revoke', as(w.admin, { method: 'POST', body: { email: w.loner.email } }))
    const reinstate = () => w.app.request('/v1/admin/accounts/reinstate', as(w.admin, { method: 'POST', body: { email: w.loner.email } }))

    const revoked = await revoke()
    expect(revoked.status).toBe(200)
    expect(await revoked.json()).toEqual({ changed: true, email: w.loner.email, sessionsEnded: 1 })
    expect((await w.app.request('/v1/session', as(w.loner))).status).toBe(401)
    expect(await (await revoke()).json()).toEqual({ changed: false, email: w.loner.email, sessionsEnded: 0 })

    // Inviting a revoked address is refused, as from the command line.
    const reinvited = await w.app.request('/v1/admin/accounts/invite', as(w.admin, { method: 'POST', body: { email: w.loner.email } }))
    expect(reinvited.status).toBe(409)
    expect(await reinvited.json()).toEqual({ error: 'revoked' })

    expect(await (await reinstate()).json()).toEqual({ changed: true, email: w.loner.email })
    expect(await (await reinstate()).json()).toEqual({ changed: false, email: w.loner.email })

    const entries = await auditEntriesMentioning(database.db, w.loner.email)
    expect(only(entries, 'invitation.revoked')).toMatchObject({ actorAccountId: w.admin.accountId, surface: 'ui', details: { sessionsEnded: 1 } })
    expect(only(entries, 'invitation.reinstated')).toMatchObject({ actorAccountId: w.admin.accountId, surface: 'ui' })
  })

  it('finds an account’s invitation whatever the case of its stored address', async () => {
    const w = await world('admin-accounts-case')
    const id = crypto.randomUUID()
    const email = uniqueEmail('case')
    await database.db.insert(user).values({ id, name: 'Case', email: email.toUpperCase() })
    await createInvitation(database.db, { email, invitedBy: null })

    const body = accountsSchema.parse(await (await w.app.request('/v1/admin/accounts', as(w.admin))).json())

    expect(body.accounts.find((row) => row.id === id)).toMatchObject({ access: 'signed_in' })
    expect(body.invitations.some((row) => row.email === email)).toBe(false)
  })

  it('will not let an admin revoke themselves, and says when an address has no invitation', async () => {
    const w = await world('admin-revoke-self')

    const self = await w.app.request('/v1/admin/accounts/revoke', as(w.admin, { method: 'POST', body: { email: w.admin.email.toUpperCase() } }))
    expect(self.status).toBe(409)
    expect(await self.json()).toEqual({ error: 'cannot_revoke_self' })
    expect((await findSignInInvitation(database.db, w.admin.email))?.revokedAt).toBeNull()

    for (const path of ['/v1/admin/accounts/revoke', '/v1/admin/accounts/reinstate']) {
      const response = await w.app.request(path, as(w.admin, { method: 'POST', body: { email: uniqueEmail('nobody') } }))
      expect(response.status, path).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_invited' })
    }
  })
})

describe('the last platform admin', () => {
  // Counted across the whole test database, so start from no admins. Every
  // test in this file grants the admins it needs.
  async function twoAdminsOnly(label: string) {
    const w = await world(label)
    await database.db.delete(platformAdmin)
    await grantPlatformAdmin(database.db, w.admin.accountId)
    await grantPlatformAdmin(database.db, w.owner.accountId)
    return { w, first: w.admin, second: w.owner }
  }

  const actorOf = (person: SignedInPerson) => ({ actor: { kind: 'account', accountId: person.accountId, email: person.email }, surface: 'ui' }) as const

  it('cannot be revoked, so someone can always reinstate access', async () => {
    const { w, first, second } = await twoAdminsOnly('last-admin')

    const revoked = await w.app.request('/v1/admin/accounts/revoke', as(first, { method: 'POST', body: { email: second.email } }))
    expect(revoked.status).toBe(200)

    // Only `first` can still sign in. Nothing may revoke them, whoever asks.
    expect(await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: first.email, now: new Date(), ...actorOf(second) })).toEqual({ kind: 'last_platform_admin', email: first.email })
    const kept = await findSignInInvitation(database.db, first.email)
    expect(kept?.revokedAt).toBeNull()
    expect((await auditEntriesAbout(database.db, kept?.id ?? '')).filter((entry) => entry.action === 'invitation.revoked')).toEqual([])
  })

  it('does not count an admin whose domain is no longer allowed, because they cannot sign in', async () => {
    const { first, second } = await twoAdminsOnly('last-admin-domain')
    // `second`'s address moves to a domain outside AUTH_ALLOWED_DOMAINS. Their invitation stays unrevoked.
    const moved = uniqueEmail('moved', 'example.net')
    await database.db.update(invitation).set({ email: moved }).where(eq(invitation.email, second.email))
    await database.db.update(user).set({ email: moved }).where(eq(user.id, second.accountId))

    expect(await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: first.email, now: new Date(), ...actorOf(second) })).toEqual({
      kind: 'last_platform_admin',
      email: first.email,
    })
    expect((await findSignInInvitation(database.db, first.email))?.revokedAt).toBeNull()
    // With that domain allowed, `second` counts again.
    expect((await revokeAccess(database.db, { allowedDomains: [...testAuthConfig.allowedDomains, 'example.net'], email: first.email, now: new Date(), ...actorOf(second) })).kind).toBe('revoked')
  })

  it('is kept when two admins revoke each other at once', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { first, second } = await twoAdminsOnly(`admin-race-${round}`)

      const outcomes = await Promise.all([
        revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: second.email, now: new Date(), ...actorOf(first) }),
        revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: first.email, now: new Date(), ...actorOf(second) }),
      ])

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['last_platform_admin', 'revoked'])
    }
  })
  // Through the route alone the refusal needs two admins acting at once:
  // the caller is an admin with access, and may not revoke themselves.
})

describe('an admin change and its audit entry commit together', () => {
  it('undoes creating a workspace when its entry cannot be written', async () => {
    const w = await world('admin-rollback-create')
    const slug = freshSlug('rollback-create')
    // The workspace's id is not known before it is made, so match on the
    // action. Each Vitest worker has its own database, and runs its files one
    // at a time, so no other test is affected.
    const restoreCreated = await failAuditEntries(database.db, { action: 'workspace.created' })

    try {
      expect((await w.app.request('/v1/admin/workspaces', as(w.admin, { method: 'POST', body: { slug, name: 'Rollback' } }))).status).toBe(500)
    } finally {
      await restoreCreated()
    }

    expect(await workspaceBySlug(slug)).toBeUndefined()
  })

  it('leaves an empty workspace when adding its owner fails, and a retry finishes it', async () => {
    const w = await world('admin-rollback-owner')
    const slug = freshSlug('rollback-owner')
    const post = () => w.app.request('/v1/admin/workspaces', as(w.admin, { method: 'POST', body: { slug, name: 'Resumed' } }))
    const restore = await failAuditEntries(database.db, { action: 'workspace.member_added', targetId: w.admin.accountId })

    try {
      expect((await post()).status).toBe(500)
    } finally {
      await restore()
    }

    const created = await workspaceBySlug(slug)
    expect(await membersOf(created?.id ?? '')).toEqual([])

    const retry = await post()
    expect(retry.status).toBe(200)
    expect(await membersOf(created?.id ?? '')).toEqual([[w.admin.accountId, 'owner']])
    only(await auditEntriesAbout(database.db, created?.id ?? ''), 'workspace.created')
  })

  it('undoes a rename when its entry cannot be written', async () => {
    const w = await world('admin-rollback-rename')
    const restore = await failAuditEntries(database.db, { action: 'workspace.renamed', targetId: w.workspace.id })

    try {
      expect((await w.app.request(`/v1/admin/workspaces/${w.workspace.slug}`, as(w.admin, { method: 'PATCH', body: { name: 'Never' } }))).status).toBe(500)
    } finally {
      await restore()
    }

    expect((await workspaceBySlug(w.workspace.slug))?.name).toBe(w.workspace.name)
  })

  it('undoes adding a member, and changing a role, when the entry cannot be written', async () => {
    const w = await world('admin-rollback-role')
    const path = (accountId: string) => `/v1/admin/workspaces/${w.workspace.slug}/members/${accountId}`
    const restore = await failAuditEntries(database.db, { workspaceId: w.workspace.id })

    try {
      expect((await w.app.request(path(w.loner.accountId), as(w.admin, { method: 'PUT', body: { role: 'viewer' } }))).status).toBe(500)
      await addMembership(database.db, w.workspace.id, w.admin.accountId, 'viewer')
      expect((await w.app.request(path(w.admin.accountId), as(w.admin, { method: 'PUT', body: { role: 'editor' } }))).status).toBe(500)
    } finally {
      await restore()
    }

    expect(await membersOf(w.workspace.id)).toHaveLength(2)
    expect(await membersOf(w.workspace.id)).toEqual(expect.arrayContaining([[w.owner.accountId, 'owner'], [w.admin.accountId, 'viewer']]))
  })

  it('undoes inviting, revoking and reinstating when the entry cannot be written', async () => {
    const w = await world('admin-rollback-access')
    const email = uniqueEmail('admin-rollback-invitee')
    const post = (path: string, address: string) => w.app.request(path, as(w.admin, { method: 'POST', body: { email: address } }))

    const restoreInvite = await failAuditEntries(database.db, { action: 'invitation.created', email })
    try {
      expect((await post('/v1/admin/accounts/invite', email)).status).toBe(500)
    } finally {
      await restoreInvite()
    }
    expect(await findSignInInvitation(database.db, email)).toBeNull()

    const restoreRevoke = await failAuditEntries(database.db, { action: 'invitation.revoked', email: w.loner.email })
    try {
      expect((await post('/v1/admin/accounts/revoke', w.loner.email)).status).toBe(500)
    } finally {
      await restoreRevoke()
    }
    expect((await findSignInInvitation(database.db, w.loner.email))?.revokedAt).toBeNull()
    expect((await w.app.request('/v1/session', as(w.loner))).status).toBe(200)

    expect((await post('/v1/admin/accounts/revoke', w.loner.email)).status).toBe(200)
    const restoreReinstate = await failAuditEntries(database.db, { action: 'invitation.reinstated', email: w.loner.email })
    try {
      expect((await post('/v1/admin/accounts/reinstate', w.loner.email)).status).toBe(500)
    } finally {
      await restoreReinstate()
    }
    expect((await findSignInInvitation(database.db, w.loner.email))?.revokedAt).toBeInstanceOf(Date)
  })
})

describe('the L0 set-up, from the API alone', () => {
  it('lets a platform admin set up all three workspaces and invite the first people', async () => {
    const app = createTestApp(database.db, silentLogger)
    const admin = await signInPerson(database.db, app, 'l0-admin')
    await grantPlatformAdmin(database.db, admin.accountId)

    // The test database outlives a run, and `make seed` tests write these
    // slugs too. Start from none of them. A seeded workspace may hold records from
    // older runs, which a delete would refuse, so old ones are renamed aside.
    const slugs = fixtureInstance.settings.seedWorkspaces.map((seed) => seed.slug)
    await database.db
      .update(workspace)
      .set({ slug: sql`${workspace.slug} || '-old-' || replace(${workspace.id}, '-', '')` })
      .where(inArray(workspace.slug, slugs))

    // 1. The admin creates every seeded workspace, and owns each.
    const [hub, team] = fixtureInstance.settings.seedWorkspaces.map((seed) => seed.slug)
    if (hub === undefined || team === undefined) {
      throw new Error('This test needs at least two seeded workspaces')
    }
    for (const seed of fixtureInstance.settings.seedWorkspaces) {
      const created = await app.request('/v1/admin/workspaces', as(admin, { method: 'POST', body: { slug: seed.slug, name: seed.name } }))
      expect(created.status, seed.slug).toBe(201)
    }

    // 2. The admin invites the first owner to sign in, and they do.
    const firstEmail = uniqueEmail('l0-first-owner')
    expect((await app.request('/v1/admin/accounts/invite', as(admin, { method: 'POST', body: { email: firstEmail } }))).status).toBe(201)
    const firstSignIn = await signInWithGoogle(app, workspaceClaims(firstEmail, { name: 'First owner' }))
    expect(firstSignIn.location.searchParams.get('error')).toBeNull()
    const [firstAccount] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, firstEmail))
    const first: SignedInPerson = { accountId: firstAccount?.id ?? '', email: firstEmail, cookie: firstSignIn.jar.header() }

    // 3. The admin finds them in the accounts list and makes them owner of one seeded workspace, the team.
    const listed = accountsSchema.parse(await (await app.request('/v1/admin/accounts', as(admin))).json())
    expect(listed.accounts.find((row) => row.email === firstEmail)).toMatchObject({ id: first.accountId, access: 'signed_in' })
    const owned = await app.request(`/v1/admin/workspaces/${team}/members/${first.accountId}`, as(admin, { method: 'PUT', body: { role: 'owner' } }))
    expect(owned.status).toBe(201)

    // 4. That owner invites a second person to the team, who signs in, sees the invitation and accepts it.
    const secondEmail = uniqueEmail('l0-second')
    const invited = await app.request(`/v1/workspaces/${team}/invitations`, as(first, { method: 'POST', body: { email: secondEmail, role: 'editor' } }))
    expect(invited.status).toBe(201)
    const secondSignIn = await signInWithGoogle(app, workspaceClaims(secondEmail, { name: 'Second person' }))
    expect(secondSignIn.location.searchParams.get('error')).toBeNull()
    const second: SignedInPerson = { accountId: '', email: secondEmail, cookie: secondSignIn.jar.header() }

    const received = z
      .object({ invitations: z.array(z.object({ id: z.string(), role: z.string(), workspace: z.object({ slug: z.string() }) })) })
      .parse(await (await app.request('/v1/invitations', as(second))).json())
    expect(received.invitations).toEqual([expect.objectContaining({ role: 'editor', workspace: expect.objectContaining({ slug: team }) })])
    const [toAccept] = received.invitations
    expect((await app.request(`/v1/invitations/${toAccept?.id ?? ''}/accept`, as(second, { method: 'POST' }))).status).toBe(200)

    // 5. Each person sees only their own workspaces.
    const workspacesOf = async (person: SignedInPerson) =>
      z
        .object({ workspaces: z.array(z.object({ slug: z.string(), role: z.string() })) })
        .parse(await (await app.request('/v1/session', as(person))).json())
        .workspaces.map((entry) => [entry.slug, entry.role])

    expect((await workspacesOf(admin)).sort()).toEqual(slugs.map((slug) => [slug, 'owner']).sort())
    expect(await workspacesOf(first)).toEqual([[team, 'owner']])
    expect(await workspacesOf(second)).toEqual([[team, 'editor']])
    expect((await app.request(`/v1/workspaces/${hub}`, as(second))).status).toBe(404)
  })
})
