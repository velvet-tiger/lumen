import { asc, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createInvitation, findInvitation as findSignInInvitation } from '../auth/invitations.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { revokeAccess } from '../auth/revocation.ts'
import { account, user, workspaceInvitation, workspaceMember } from '../db/schema/index.ts'
import { createTestApp, FROM_COMMAND_LINE, signInWithGoogle, testAuthConfig, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { auditEntriesMentioning } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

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
  readonly workspace: TestWorkspace
  readonly other: TestWorkspace
  readonly owner: SignedInPerson
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  /** Owner of `other`, and in no role in `workspace`. */
  readonly outsider: SignedInPerson
  /** A pending invitation in `workspace`. */
  readonly invitationId: string
}

/** Two workspaces: one with an owner, editor and viewer, and one the outsider owns. */
async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger)
  // One at a time: each sign-in stubs Google's token endpoint with its own claims.
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const workspace = await createTestWorkspace(database.db, `${label}-a`)
  const other = await createTestWorkspace(database.db, `${label}-b`)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, editor.accountId, 'editor')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, other.id, outsider.accountId, 'owner')

  const invited = await app.request(
    `/v1/workspaces/${workspace.slug}/invitations`,
    as(owner, { method: 'POST', body: { email: uniqueEmail(`${label}-pending`), role: 'viewer' } }),
  )
  expect(invited.status).toBe(201)
  const { invitation } = (await invited.json()) as { invitation: { id: string } }

  return { app, workspace, other, owner, editor, viewer, outsider, invitationId: invitation.id }
}

/** Everything stored for a workspace's members and invitations, to show a request changed nothing. */
async function rowsOf(workspaceId: string) {
  return {
    members: await database.db
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.workspaceId, workspaceId))
      .orderBy(asc(workspaceMember.id)),
    invitations: await database.db
      .select()
      .from(workspaceInvitation)
      .where(eq(workspaceInvitation.workspaceId, workspaceId))
      .orderBy(asc(workspaceInvitation.id)),
  }
}

/** Every workspace route, as requests one person makes against `slug`. */
function everyRoute(w: World, slug: string) {
  return [
    { path: `/v1/workspaces/${slug}`, method: 'GET' },
    { path: `/v1/workspaces/${slug}/members`, method: 'GET' },
    { path: `/v1/workspaces/${slug}/members/${w.viewer.accountId}`, method: 'PUT', body: { role: 'editor' } },
    { path: `/v1/workspaces/${slug}/members/${w.viewer.accountId}`, method: 'DELETE' },
    { path: `/v1/workspaces/${slug}/invitations`, method: 'POST', body: { email: uniqueEmail('route'), role: 'viewer' } },
    { path: `/v1/workspaces/${slug}/invitations/${w.invitationId}`, method: 'DELETE' },
    { path: `/v1/workspaces/${slug}/invitations`, method: 'GET' },
    { path: `/v1/workspaces/${slug}/invitations/${w.invitationId}/resend`, method: 'POST' },
  ] as const
}

describe('workspace routes without a session', () => {
  it('answer 401', async () => {
    const w = await world('signed-out')
    const routes = [
      ...everyRoute(w, w.workspace.slug),
      { path: `/v1/invitations/${w.invitationId}/accept`, method: 'POST' },
      { path: `/v1/invitations/${w.invitationId}/decline`, method: 'POST' },
      { path: '/v1/invitations', method: 'GET' },
    ]

    for (const route of routes) {
      const response = await w.app.request(route.path, { method: route.method })

      expect(response.status, `${route.method} ${route.path}`).toBe(401)
      expect(await response.json()).toEqual({ error: 'unauthenticated' })
    }
  })
})

describe('workspace isolation', () => {
  it('answers 404 to every route in a workspace the caller is not in, and changes nothing', async () => {
    const w = await world('isolation')
    const before = await rowsOf(w.workspace.id)

    for (const route of everyRoute(w, w.workspace.slug)) {
      const response = await w.app.request(route.path, as(w.outsider, route))

      expect(response.status, `${route.method} ${route.path}`).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ error: 'not_found' })
    }

    expect(await rowsOf(w.workspace.id)).toEqual(before)
  })

  it('gives a workspace that does not exist the same answer', async () => {
    const w = await world('missing')

    for (const route of everyRoute(w, 'no-such-workspace')) {
      const response = await w.app.request(route.path, as(w.owner, route))

      expect(response.status, `${route.method} ${route.path}`).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }
  })

  it('does not reach one workspace through the slug of another', async () => {
    const w = await world('cross')
    const before = await rowsOf(w.workspace.id)

    // The outsider owns `other`, and names a member and an invitation of `workspace`.
    for (const route of everyRoute(w, w.other.slug).slice(2)) {
      // Inviting and listing invitations name nothing in `workspace`.
      if (route.path.endsWith('/invitations')) {
        continue
      }

      const response = await w.app.request(route.path, as(w.outsider, route))

      expect(response.status, `${route.method} ${route.path}`).toBe(404)
    }

    expect(await rowsOf(w.workspace.id)).toEqual(before)
  })

  it('gives a platform admin no access to a workspace they are not a member of', async () => {
    const w = await world('admin')
    await grantPlatformAdmin(database.db, w.outsider.accountId)

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members`, as(w.outsider))

    expect(response.status).toBe(404)
  })

  it('lists only the caller’s workspaces in the session', async () => {
    const w = await world('session')

    const response = await w.app.request('/v1/session', as(w.editor))
    const body = (await response.json()) as { workspaces: unknown }

    expect(body.workspaces).toEqual([{ id: w.workspace.id, slug: w.workspace.slug, name: w.workspace.name, role: 'editor' }])
  })
})

describe('roles in a workspace', () => {
  it('lets every member read the workspace and its members', async () => {
    const w = await world('read')

    for (const person of [w.owner, w.editor, w.viewer]) {
      const workspace = await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(person))
      expect(workspace.status).toBe(200)

      const members = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members`, as(person))
      const body = (await members.json()) as { members: { email: string; role: string }[] }
      expect(body.members.map((member) => member.role).sort()).toEqual(['editor', 'owner', 'viewer'])
    }

    const own = await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(w.viewer))
    expect(await own.json()).toEqual({ workspace: { ...w.workspace, role: 'viewer' } })
  })

  it('answers 403 to an editor or viewer on owner-only changes, and changes nothing', async () => {
    const w = await world('forbidden')
    const before = await rowsOf(w.workspace.id)

    for (const person of [w.editor, w.viewer]) {
      for (const route of everyRoute(w, w.workspace.slug).slice(2)) {
        const response = await w.app.request(route.path, as(person, route))

        expect(response.status, `${route.method} ${route.path}`).toBe(403)
        expect(await response.json()).toEqual({ error: 'forbidden' })
      }
    }

    expect(await rowsOf(w.workspace.id)).toEqual(before)
  })

  it('lets the owner change a role and remove a member', async () => {
    const w = await world('owner-changes')

    const changed = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.viewer.accountId}`, as(w.owner, { method: 'PUT', body: { role: 'editor' } }))
    expect(changed.status).toBe(204)

    const removed = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.editor.accountId}`, as(w.owner, { method: 'DELETE' }))
    expect(removed.status).toBe(204)

    const roles = (await rowsOf(w.workspace.id)).members.map((member) => [member.userId, member.role])
    expect(roles).toEqual(expect.arrayContaining([[w.viewer.accountId, 'editor'], [w.owner.accountId, 'owner']]))
    expect(roles).toHaveLength(2)

    const gone = await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(w.editor))
    expect(gone.status).toBe(404)
  })

  it('refuses a role that is not owner, editor or viewer', async () => {
    const w = await world('bad-role')

    for (const role of ['admin', 'member', 'owner,editor']) {
      const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.viewer.accountId}`, as(w.owner, { method: 'PUT', body: { role } }))

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })

  it('never removes or demotes the last owner', async () => {
    const w = await world('last-owner')
    const path = `/v1/workspaces/${w.workspace.slug}/members/${w.owner.accountId}`

    const demoted = await w.app.request(path, as(w.owner, { method: 'PUT', body: { role: 'editor' } }))
    expect(demoted.status).toBe(409)
    expect(await demoted.json()).toEqual({ error: 'last_owner' })

    const removed = await w.app.request(path, as(w.owner, { method: 'DELETE' }))
    expect(removed.status).toBe(409)
    expect(await removed.json()).toEqual({ error: 'last_owner' })

    // With a second owner, the first may step down.
    const promoted = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.editor.accountId}`, as(w.owner, { method: 'PUT', body: { role: 'owner' } }))
    expect(promoted.status).toBe(204)
    expect((await w.app.request(path, as(w.owner, { method: 'PUT', body: { role: 'editor' } }))).status).toBe(204)
  })

  it('refuses a change from another origin', async () => {
    const w = await world('origin')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.viewer.accountId}`, {
      method: 'PUT',
      headers: { cookie: w.owner.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'editor' }),
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })
})

describe('workspace invitations', () => {
  it('creates the sign-in invitation too, and a retry returns the same invitation', async () => {
    const w = await world('invite')
    const email = uniqueEmail('invitee')
    const path = `/v1/workspaces/${w.workspace.slug}/invitations`

    const first = await w.app.request(path, as(w.owner, { method: 'POST', body: { email: email.toUpperCase(), role: 'editor' } }))
    expect(first.status).toBe(201)
    const created = (await first.json()) as { invitation: { id: string; email: string; role: string; expiresAt: string } }
    expect(created.invitation).toMatchObject({ email, role: 'editor' })

    const signIn = await findSignInInvitation(database.db, email)
    expect(signIn?.invitedBy).toBe(w.owner.accountId)

    const retry = await w.app.request(path, as(w.owner, { method: 'POST', body: { email, role: 'editor' } }))
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual(created)

    const otherRole = await w.app.request(path, as(w.owner, { method: 'POST', body: { email, role: 'viewer' } }))
    expect(otherRole.status).toBe(409)
    expect(await otherRole.json()).toEqual({ error: 'already_invited' })
  })

  it('refuses an address outside the allowed domains, and writes nothing', async () => {
    const w = await world('invite-domain')
    const email = uniqueEmail('outside', 'example.net')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner, { method: 'POST', body: { email, role: 'viewer' } }))

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'domain_not_allowed' })
    expect(await findSignInInvitation(database.db, email)).toBeNull()
  })

  it('refuses to invite a member', async () => {
    const w = await world('invite-member')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner, { method: 'POST', body: { email: w.viewer.email, role: 'editor' } }))

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'already_member' })
  })

  it('lets only the invited address accept, once', async () => {
    const w = await world('accept')
    const email = uniqueEmail('accepts')
    const invited = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner, { method: 'POST', body: { email, role: 'editor' } }))
    const { invitation } = (await invited.json()) as { invitation: { id: string } }
    const acceptPath = `/v1/invitations/${invitation.id}/accept`

    // Someone else, signed in, gets the same answer as for no invitation at all,
    // and nothing changes.
    const before = await rowsOf(w.workspace.id)
    const stranger = await w.app.request(acceptPath, as(w.outsider, { method: 'POST' }))
    expect(stranger.status).toBe(404)
    expect(await stranger.json()).toEqual({ error: 'not_found' })
    expect(await rowsOf(w.workspace.id)).toEqual(before)

    // The workspace invitation also lets the address sign in.
    const signIn = await signInWithGoogle(w.app, workspaceClaims(email, { name: 'Invitee' }))
    expect(signIn.location.searchParams.get('error')).toBeNull()
    const invitee: SignedInPerson = { accountId: '', email, cookie: signIn.jar.header() }

    const accepted = await w.app.request(acceptPath, as(invitee, { method: 'POST' }))
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual({ workspace: { ...w.workspace, role: 'editor' } })

    const session = (await (await w.app.request('/v1/session', as(invitee))).json()) as { workspaces: unknown }
    expect(session.workspaces).toEqual([{ id: w.workspace.id, slug: w.workspace.slug, name: w.workspace.name, role: 'editor' }])

    expect((await w.app.request(acceptPath, as(invitee, { method: 'POST' }))).status).toBe(404)
  })

  it('on cancel, also removes a sign-in invitation that was only for it', async () => {
    const w = await world('cancel')
    const email = uniqueEmail('cancelled')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')

    const cancelled = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${invitation}`, as(w.owner, { method: 'DELETE' }))
    expect(cancelled.status).toBe(204)
    expect(await findSignInInvitation(database.db, email)).toBeNull()

    const again = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${invitation}`, as(w.owner, { method: 'DELETE' }))
    expect(again.status).toBe(404)

    const signIn = await signInWithGoogle(w.app, workspaceClaims(email))
    expect(signIn.location.searchParams.get('error')).toBe('not_invited')
  })

  it('on cancel, keeps a sign-in invitation someone else sent, and records no removal', async () => {
    const w = await world('cancel-admin-invite')
    await grantPlatformAdmin(database.db, w.outsider.accountId)
    const email = uniqueEmail('admin-invited')
    expect((await w.app.request('/v1/admin/accounts/invite', as(w.outsider, { method: 'POST', body: { email } }))).status).toBe(201)
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')

    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${invitation}`, as(w.owner, { method: 'DELETE' }))).status).toBe(204)

    expect((await findSignInInvitation(database.db, email))?.invitedBy).toBe(w.outsider.accountId)
    expect((await auditEntriesMentioning(database.db, email)).filter((entry) => entry.action === 'invitation.removed')).toEqual([])
  })

  it('on cancel, keeps a sign-in invitation the person still needs', async () => {
    const w = await world('cancel-keep')

    // Another live workspace invitation for the same address.
    const twice = uniqueEmail('invited-twice')
    const inA = await inviteTo(w, w.workspace, w.owner, twice, 'viewer')
    await inviteTo(w, w.other, w.outsider, twice, 'viewer')
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${inA}`, as(w.owner, { method: 'DELETE' }))).status).toBe(204)
    expect(await findSignInInvitation(database.db, twice)).not.toBeNull()

    // A person who already signed in and is a member elsewhere.
    const inOther = await inviteTo(w, w.other, w.outsider, w.viewer.email, 'editor')
    expect((await w.app.request(`/v1/workspaces/${w.other.slug}/invitations/${inOther}`, as(w.outsider, { method: 'DELETE' }))).status).toBe(204)
    expect(await findSignInInvitation(database.db, w.viewer.email)).not.toBeNull()

    // A revoked address keeps its revoked invitation.
    const revoked = uniqueEmail('revoked-after-invite')
    const forRevoked = await inviteTo(w, w.workspace, w.owner, revoked, 'viewer')
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: revoked, now: new Date(), ...FROM_COMMAND_LINE })
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${forRevoked}`, as(w.owner, { method: 'DELETE' }))).status).toBe(204)
    expect((await findSignInInvitation(database.db, revoked))?.revokedAt).toBeInstanceOf(Date)
  })
})

const invitationListSchema = z.object({
  invitations: z.array(z.object({ id: z.string(), email: z.string(), role: z.string(), expiresAt: z.iso.datetime() })),
})

const receivedListSchema = z.object({
  invitations: z.array(
    z.object({
      id: z.string(),
      role: z.string(),
      expiresAt: z.iso.datetime(),
      workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
    }),
  ),
})

/** Signs `email` in through Google, after it was invited to a workspace. */
async function signInInvitee(w: World, email: string): Promise<SignedInPerson> {
  const signIn = await signInWithGoogle(w.app, workspaceClaims(email))
  expect(signIn.location.searchParams.get('error')).toBeNull()
  const [row] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))
  return { accountId: row?.id ?? '', email, cookie: signIn.jar.header() }
}

describe('pending invitations, for the workspace owner', () => {
  it('lists every pending invitation, expired ones too, and nothing else', async () => {
    const w = await world('list-invitations')
    const expired = await inviteTo(w, w.workspace, w.owner, uniqueEmail('list-expired'), 'editor')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, expired))
    const cancelled = await inviteTo(w, w.workspace, w.owner, uniqueEmail('list-cancelled'), 'viewer')
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${cancelled}`, as(w.owner, { method: 'DELETE' }))).status).toBe(204)

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner))

    expect(response.status).toBe(200)
    const ids = invitationListSchema.parse(await response.json()).invitations.map((invitation) => invitation.id)
    expect(ids.sort()).toEqual([w.invitationId, expired].sort())
  })

  it('resends an invitation as a new one with a fresh expiry, and cancels the old one', async () => {
    const w = await world('resend')
    const email = uniqueEmail('resent')
    const old = await inviteTo(w, w.workspace, w.owner, email, 'editor')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, old))

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${old}/resend`, as(w.owner, { method: 'POST' }))

    expect(response.status).toBe(201)
    const { invitation } = z.object({ invitation: invitationListSchema.shape.invitations.element }).parse(await response.json())
    expect(invitation).toMatchObject({ email, role: 'editor' })
    expect(invitation.id).not.toBe(old)
    expect(new Date(invitation.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000)
    const statuses = (await rowsOf(w.workspace.id)).invitations.filter((row) => row.email === email).map((row) => [row.id, row.status])
    expect(statuses).toEqual(expect.arrayContaining([[old, 'canceled'], [invitation.id, 'pending']]))
    expect(statuses).toHaveLength(2)

    // The old one is gone: resending or cancelling it again finds nothing.
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${old}/resend`, as(w.owner, { method: 'POST' }))).status).toBe(404)
  })

  it('will not resend to an address outside the allowed domains, or to someone now a member', async () => {
    const w = await world('resend-refused')
    // An invitation written before its domain left AUTH_ALLOWED_DOMAINS.
    const outside = crypto.randomUUID()
    await database.db.insert(workspaceInvitation).values({
      id: outside,
      workspaceId: w.workspace.id,
      email: uniqueEmail('gone', 'example.net'),
      role: 'viewer',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
      inviterId: w.owner.accountId,
    })
    const joinerEmail = uniqueEmail('joined-meanwhile')
    const joining = await inviteTo(w, w.workspace, w.owner, joinerEmail, 'viewer')
    const joiner = await signInInvitee(w, joinerEmail)
    await addMembership(database.db, w.workspace.id, joiner.accountId, 'editor')
    const before = await rowsOf(w.workspace.id)

    const domain = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${outside}/resend`, as(w.owner, { method: 'POST' }))
    const member = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${joining}/resend`, as(w.owner, { method: 'POST' }))

    expect(domain.status).toBe(422)
    expect(await domain.json()).toEqual({ error: 'domain_not_allowed' })
    expect(member.status).toBe(409)
    expect(await member.json()).toEqual({ error: 'already_member' })
    expect(await rowsOf(w.workspace.id)).toEqual(before)
  })

  it('will not resend to a revoked address, and changes nothing', async () => {
    const w = await world('resend-revoked')
    const email = uniqueEmail('resend-revoked')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })
    const before = await rowsOf(w.workspace.id)

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations/${invitation}/resend`, as(w.owner, { method: 'POST' }))

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'revoked' })
    expect(await rowsOf(w.workspace.id)).toEqual(before)
  })
})

describe('invitations, for the person invited', () => {
  it('lists only the caller’s own live invitations, with their workspace', async () => {
    const w = await world('received')
    const email = uniqueEmail('receiver')
    const live = await inviteTo(w, w.workspace, w.owner, email, 'editor')
    const expired = await inviteTo(w, w.other, w.outsider, email, 'viewer')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, expired))
    const receiver = await signInInvitee(w, email)

    const response = await w.app.request('/v1/invitations', as(receiver))

    expect(response.status).toBe(200)
    expect(receivedListSchema.parse(await response.json()).invitations).toEqual([
      { id: live, role: 'editor', expiresAt: expect.any(String), workspace: { id: w.workspace.id, slug: w.workspace.slug, name: w.workspace.name } },
    ])
    // Somebody else sees none of them.
    expect(receivedListSchema.parse(await (await w.app.request('/v1/invitations', as(w.viewer))).json()).invitations).toEqual([])
  })

  it('lets the person invited decline, once, and nobody else', async () => {
    const w = await world('decline')
    const email = uniqueEmail('decliner')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    const receiver = await signInInvitee(w, email)
    const path = `/v1/invitations/${invitation}/decline`

    const before = await rowsOf(w.workspace.id)
    const stranger = await w.app.request(path, as(w.outsider, { method: 'POST' }))
    expect(stranger.status).toBe(404)
    expect(await stranger.json()).toEqual({ error: 'not_found' })
    expect(await rowsOf(w.workspace.id)).toEqual(before)

    expect((await w.app.request(path, as(receiver, { method: 'POST' }))).status).toBe(204)
    const [row] = await database.db.select({ status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invitation))
    expect(row?.status).toBe('rejected')
    expect((await w.app.request(path, as(receiver, { method: 'POST' }))).status).toBe(404)
    expect((await w.app.request(`/v1/invitations/${invitation}/accept`, as(receiver, { method: 'POST' }))).status).toBe(404)
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(receiver))).status).toBe(404)
  })

  it('answers 404 to declining an expired invitation', async () => {
    const w = await world('decline-expired')
    const email = uniqueEmail('decline-late')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, invitation))
    const receiver = await signInInvitee(w, email)

    expect((await w.app.request(`/v1/invitations/${invitation}/decline`, as(receiver, { method: 'POST' }))).status).toBe(404)
  })
})

/** Invites `email` to `target` as `inviter`, and returns the invitation id. */
async function inviteTo(w: World, target: TestWorkspace, inviter: SignedInPerson, email: string, role: string): Promise<string> {
  const response = await w.app.request(`/v1/workspaces/${target.slug}/invitations`, as(inviter, { method: 'POST', body: { email, role } }))
  expect(response.status).toBe(201)
  const { invitation } = (await response.json()) as { invitation: { id: string } }
  return invitation.id
}

describe('revoked access', () => {
  it('is not restored by a workspace invitation from someone in another workspace', async () => {
    // The scenario a review proved before revocation existed: X is an editor
    // in B, loses access, then is invited to A by A's owner, who has no role in B.
    const w = await world('revoked')
    const x = w.editor
    const b = w.workspace
    const a = w.other
    const ownerOfA = w.outsider

    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: x.email, now: new Date(), ...FROM_COMMAND_LINE })

    const invited = await w.app.request(`/v1/workspaces/${a.slug}/invitations`, as(ownerOfA, { method: 'POST', body: { email: x.email, role: 'viewer' } }))
    expect(invited.status).toBe(409)
    expect(await invited.json()).toEqual({ error: 'revoked' })
    expect((await rowsOf(a.id)).invitations).toEqual([])
    expect((await findSignInInvitation(database.db, x.email))?.revokedAt).toBeInstanceOf(Date)

    // The old session is gone, and signing in again is refused.
    expect((await w.app.request(`/v1/workspaces/${b.slug}`, as(x))).status).toBe(401)
    // The same Google identity as before, so only the revocation can refuse it.
    const [google] = await database.db.select({ sub: account.accountId }).from(account).where(eq(account.userId, x.accountId))
    const signIn = await signInWithGoogle(w.app, workspaceClaims(x.email, { sub: google?.sub ?? '' }))
    expect(signIn.location.searchParams.get('error')).toBe('not_invited')
  })

  it('is not cleared by inviting the address to sign in again', async () => {
    const w = await world('revoked-invite')
    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email: w.viewer.email, now: new Date(), ...FROM_COMMAND_LINE })

    expect(await createInvitation(database.db, { email: w.viewer.email, invitedBy: null })).toEqual({ kind: 'already_invited' })
    expect((await findSignInInvitation(database.db, w.viewer.email))?.revokedAt).toBeInstanceOf(Date)
  })
})

describe('concurrent owner changes', () => {
  // Each round: two owners act on each other at once. Without the deferred
  // trigger both requests pass the service's owner count and leave none.
  const ROUNDS = 5

  async function twoOwners(label: string) {
    const w = await world(label)
    await database.db.update(workspaceMember).set({ role: 'owner' }).where(eq(workspaceMember.userId, w.editor.accountId))
    return { w, first: w.owner, second: w.editor }
  }

  async function owners(workspaceId: string): Promise<number> {
    return (await rowsOf(workspaceId)).members.filter((member) => member.role === 'owner').length
  }

  /**
   * One request wins. The other is refused: 409 `last_owner` when both
   * passed the service's checks before either committed (the race the
   * trigger closes). On a slow runner the two can run one after the other
   * instead, and then the loser is no longer an owner (403) or no longer a
   * member (404). Either way exactly one owner must remain.
   */
  async function expectOneWinner(responses: readonly Response[]): Promise<void> {
    const statuses = responses.map((response) => response.status).sort()

    expect(statuses[0]).toBe(204)
    expect([403, 404, 409]).toContain(statuses[1])

    const raced = responses.find((response) => response.status === 409)
    if (raced !== undefined) {
      expect(await raced.json()).toEqual({ error: 'last_owner' })
    }
  }

  it('never leaves a workspace without an owner when both are removed at once', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { w, first, second } = await twoOwners(`race-delete-${round}`)
      const path = (target: SignedInPerson) => `/v1/workspaces/${w.workspace.slug}/members/${target.accountId}`

      const responses = await Promise.all([
        w.app.request(path(second), as(first, { method: 'DELETE' })),
        w.app.request(path(first), as(second, { method: 'DELETE' })),
      ])

      expect(await owners(w.workspace.id)).toBe(1)
      await expectOneWinner(responses)
    }
  })

  it('never leaves a workspace without an owner when both are demoted at once', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { w, first, second } = await twoOwners(`race-demote-${round}`)
      const path = (target: SignedInPerson) => `/v1/workspaces/${w.workspace.slug}/members/${target.accountId}`

      const responses = await Promise.all([
        w.app.request(path(second), as(first, { method: 'PUT', body: { role: 'viewer' } })),
        w.app.request(path(first), as(second, { method: 'PUT', body: { role: 'viewer' } })),
      ])

      expect(await owners(w.workspace.id)).toBe(1)
      await expectOneWinner(responses)
    }
  })
})

describe('requests the routes refuse or answer plainly', () => {
  it('refuses a change with no Origin, or Origin "null"', async () => {
    const w = await world('origin-missing')
    const path = `/v1/workspaces/${w.workspace.slug}/members/${w.viewer.accountId}`
    const body = JSON.stringify({ role: 'editor' })

    const missing = await w.app.request(path, { method: 'PUT', headers: { cookie: w.owner.cookie, 'content-type': 'application/json' }, body })
    expect(missing.status).toBe(403)
    expect(await missing.json()).toEqual({ error: 'forbidden_origin' })

    const sandboxed = await w.app.request(path, { method: 'PUT', headers: { cookie: w.owner.cookie, origin: 'null', 'content-type': 'application/json' }, body })
    expect(sandboxed.status).toBe(403)
  })

  it('treats HEAD as a read, not a change', async () => {
    const w = await world('head')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}`, { method: 'HEAD', headers: { cookie: w.viewer.cookie } })

    expect(response.status).toBe(200)
  })

  it('answers 400 to a body that is not JSON', async () => {
    const w = await world('not-json')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.viewer.accountId}`, {
      method: 'PUT',
      headers: { cookie: w.owner.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
      body: '{not json',
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
  })

  it('answers 400 to an address that is not an email address', async () => {
    const w = await world('bad-email')

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/invitations`, as(w.owner, { method: 'POST', body: { email: 'not-an-address', role: 'viewer' } }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_email' })
  })

  it('lets an owner remove themselves while another owner remains', async () => {
    const w = await world('self-remove')
    await database.db.update(workspaceMember).set({ role: 'owner' }).where(eq(workspaceMember.userId, w.editor.accountId))

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/members/${w.owner.accountId}`, as(w.owner, { method: 'DELETE' }))

    expect(response.status).toBe(204)
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}`, as(w.owner))).status).toBe(404)
  })

  it('answers 404 to accepting an expired invitation', async () => {
    const w = await world('expired')
    const email = uniqueEmail('late')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, invitation))
    const signIn = await signInWithGoogle(w.app, workspaceClaims(email))

    const response = await w.app.request(`/v1/invitations/${invitation}/accept`, as({ accountId: '', email, cookie: signIn.jar.header() }, { method: 'POST' }))

    expect(response.status).toBe(404)
  })

  it('invites an address again once its last invitation expired', async () => {
    const w = await world('reinvite')
    const email = uniqueEmail('again')
    const first = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    await database.db.update(workspaceInvitation).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(workspaceInvitation.id, first))

    const second = await inviteTo(w, w.workspace, w.owner, email, 'editor')

    expect(second).not.toBe(first)
    const statuses = (await rowsOf(w.workspace.id)).invitations.filter((row) => row.email === email).map((row) => [row.id, row.status])
    expect(statuses).toEqual(expect.arrayContaining([[first, 'canceled'], [second, 'pending']]))
  })

  it('answers 409 to accepting an invitation when already a member', async () => {
    const w = await world('already-member')
    const email = uniqueEmail('joins-early')
    const invitation = await inviteTo(w, w.workspace, w.owner, email, 'viewer')
    const signIn = await signInWithGoogle(w.app, workspaceClaims(email))
    const [joined] = await database.db.select({ id: user.id }).from(user).where(eq(user.email, email))
    await addMembership(database.db, w.workspace.id, joined?.id ?? '', 'editor')

    const response = await w.app.request(`/v1/invitations/${invitation}/accept`, as({ accountId: '', email, cookie: signIn.jar.header() }, { method: 'POST' }))

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'already_member' })
  })

  it('keeps an invitation, and lets it be accepted, after the inviter account is deleted', async () => {
    const w = await world('inviter-gone')
    // A second owner sends the invitation, then their account is deleted.
    await database.db.update(workspaceMember).set({ role: 'owner' }).where(eq(workspaceMember.userId, w.editor.accountId))
    const email = uniqueEmail('orphan')
    const invitation = await inviteTo(w, w.workspace, w.editor, email, 'viewer')
    await database.db.delete(user).where(eq(user.id, w.editor.accountId))

    const [row] = await database.db.select({ inviterId: workspaceInvitation.inviterId }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invitation))
    expect(row).toEqual({ inviterId: null })

    const signIn = await signInWithGoogle(w.app, workspaceClaims(email))
    const response = await w.app.request(`/v1/invitations/${invitation}/accept`, as({ accountId: '', email, cookie: signIn.jar.header() }, { method: 'POST' }))
    expect(response.status).toBe(200)
  })
})
