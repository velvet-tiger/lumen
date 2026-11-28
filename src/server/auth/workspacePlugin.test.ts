import { APIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { user, workspaceInvitation, workspaceMember } from '../db/schema/index.ts'
import { auditEntriesAbout, auditEntriesIn } from '../testing/audit.ts'
import { createTestApp, createTestAuth, signInWithGoogle, testAuthConfig, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import { createBetterAuth } from './createAuth.ts'
import { createInvitation, createInvitationLookup } from './invitations.ts'
import { grantPlatformAdmin } from './platformAdmins.ts'
import { classifyWorkspaceError, WORKSPACE_INVITATION_LIFETIME_SECONDS, workspacePlugin, workspacePluginPaths } from './workspacePlugin.ts'

/**
 * Better Auth 1.7.28's organization plugin, as Lumen configures it (ADR-0003).
 * These pin the two behaviours the design rests on, against real Postgres:
 * the plugin's HTTP paths are closed, and only Lumen's three roles can be
 * stored, whatever the plugin itself would accept.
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

function betterAuth() {
  return createBetterAuth({
    config: testAuthConfig,
    db: database.db,
    logger: silentLogger,
    invitations: createInvitationLookup(database.db),
    now: () => new Date(),
  })
}

/** An owner with a session, in a fresh workspace, plus a viewer in it. */
async function ownedWorkspace(label: string) {
  const app = createTestApp(database.db, silentLogger)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const workspace = await createTestWorkspace(database.db, label)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')

  const [viewerRow] = await database.db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(eq(workspaceMember.userId, viewer.accountId))

  return { app, owner, viewer, workspace, viewerMemberId: viewerRow?.id ?? '', headers: new Headers({ cookie: owner.cookie }) }
}

/** What a plugin call did: its value, or the Lumen refusal its error maps to. Unexpected errors fail the test. */
async function outcome(call: () => Promise<unknown>): Promise<string> {
  try {
    await call()
    return 'accepted'
  } catch (error: unknown) {
    const refusal = classifyWorkspaceError(error)

    if (refusal === null) {
      throw error
    }

    return refusal
  }
}

describe('the plugin behind disabledPaths', () => {
  const paths = workspacePluginPaths(workspacePlugin({ mayCreateWorkspace: () => Promise.resolve(false) }))

  it('reads all 22 of its HTTP paths from the plugin', () => {
    expect(paths).toHaveLength(22)
    expect(paths.every((path) => path.startsWith('/organization/'))).toBe(true)
  })

  it('answers 404 on every one of them over HTTP, with a live session', async () => {
    const { app, owner } = await ownedWorkspace('closed')

    for (const path of paths) {
      for (const method of ['GET', 'POST']) {
        const response = await app.request(`/v1/auth${path}`, {
          method,
          headers: { cookie: owner.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
          ...(method === 'POST' ? { body: '{}' } : {}),
        })

        expect(response.status, `${method} ${path}`).toBe(404)
      }
    }
  })

  it('still answers server-side calls', async () => {
    const { owner, workspace, headers } = await ownedWorkspace('server-side')
    const auth = betterAuth()

    const listed = await auth.api.listMembers({ headers, query: { organizationId: workspace.id } })
    expect(listed.members.map((member) => member.role).sort()).toEqual(['owner', 'viewer'])

    const invited = await auth.api.createInvitation({
      headers,
      body: { email: `server-side-${owner.accountId}@example.com`, role: 'editor', organizationId: workspace.id },
    })
    expect(invited.status).toBe('pending')
  })

  it('lets only a platform admin create a workspace with their session', async () => {
    const { owner, headers } = await ownedWorkspace('create')
    const auth = betterAuth()
    const create = () =>
      auth.api.createOrganization({ headers, body: { name: 'Created', slug: `created-${owner.accountId.toLowerCase()}` } })

    expect(await outcome(create)).toBe('forbidden')

    await grantPlatformAdmin(database.db, owner.accountId)
    const created = await create()

    expect(created?.members[0]?.role).toBe('owner')
  })

  it('skips the platform admin check for a call with no session, which only trusted code can make', async () => {
    // 1.7.28 treats a server-side call naming userId, with no session, as a
    // "system action" (routes/crud-org.mjs). The HTTP path is closed, so only
    // Lumen's own code can make one.
    const { owner } = await ownedWorkspace('system-action')

    const created = await betterAuth().api.createOrganization({
      body: { name: 'System', slug: `system-${owner.accountId.toLowerCase()}`, userId: owner.accountId },
    })

    expect(created?.members[0]?.role).toBe('owner')
  })

  it('gives a new invitation a lifetime of seven days', async () => {
    const { owner, workspace, headers } = await ownedWorkspace('expiry')

    const invited = await betterAuth().api.createInvitation({
      headers,
      body: { email: `expiry-${owner.accountId}@example.com`, role: 'viewer', organizationId: workspace.id },
    })
    const seconds = (new Date(invited.expiresAt).getTime() - Date.now()) / 1000

    expect(WORKSPACE_INVITATION_LIFETIME_SECONDS).toBe(7 * 24 * 60 * 60)
    expect(Math.abs(seconds - WORKSPACE_INVITATION_LIFETIME_SECONDS)).toBeLessThan(60)
  })
})

describe('roles the plugin would accept but the database refuses', () => {
  // 1.7.28 accepts its default roles alongside custom ones, and comma-separated
  // lists of roles. The CHECK constraints are Lumen's guard.
  const refusedRoles = ['admin', 'member', 'owner,editor'] as const

  for (const role of refusedRoles) {
    it(`refuses "${role}" from updateMemberRole and leaves the member as they were`, async () => {
      const { workspace, viewerMemberId, headers } = await ownedWorkspace('update-role')

      const result = await outcome(() =>
        betterAuth().api.updateMemberRole({ headers, body: { memberId: viewerMemberId, role, organizationId: workspace.id } }),
      )

      expect(result).toBe('invalid_role')
      const [row] = await database.db.select({ role: workspaceMember.role }).from(workspaceMember).where(eq(workspaceMember.id, viewerMemberId))
      expect(row?.role).toBe('viewer')
    })

    it(`refuses "${role}" from createInvitation and writes no invitation`, async () => {
      const { workspace, headers } = await ownedWorkspace('invite-role')

      const result = await outcome(() =>
        betterAuth().api.createInvitation({
          headers,
          // The plugin's types already refuse these roles, but its runtime
          // check accepts them (ADR-0003). This sends what a caller ignoring
          // the types could send, to show the database refuses it.
          // @ts-expect-error -- a role outside Lumen's three, on purpose
          body: { email: `invite-role-${workspace.id}@example.com`, role, organizationId: workspace.id },
        }),
      )

      expect(result).toBe('invalid_role')
      const rows = await database.db.select().from(workspaceInvitation).where(eq(workspaceInvitation.workspaceId, workspace.id))
      expect(rows).toEqual([])
    })

    it(`refuses "${role}" from addMember and adds nobody`, async () => {
      const { app, workspace } = await ownedWorkspace('add-role')
      const newcomer = await signInPerson(database.db, app, 'add-role-newcomer')

      const result = await outcome(() =>
        // @ts-expect-error -- a role outside Lumen's three, on purpose (see createInvitation above)
        betterAuth().api.addMember({ body: { userId: newcomer.accountId, organizationId: workspace.id, role } }),
      )

      expect(result).toBe('invalid_role')
      const rows = await database.db.select().from(workspaceMember).where(eq(workspaceMember.userId, newcomer.accountId))
      expect(rows).toEqual([])
    })
  }
})

describe('classifyWorkspaceError', () => {
  it('maps each plugin refusal Lumen expects, and nothing else', () => {
    const cases = [
      ['INVITATION_LIMIT_REACHED', 'limit_reached'],
      ['ORGANIZATION_MEMBERSHIP_LIMIT_REACHED', 'limit_reached'],
      ['EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION', 'email_unverified'],
      ['USER_NOT_FOUND', 'not_found'],
      ['YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION', 'not_found'],
      ['YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER', 'last_owner'],
    ] as const

    for (const [code, refusal] of cases) {
      expect(classifyWorkspaceError(new APIError('BAD_REQUEST', { code, message: code })), code).toBe(refusal)
    }

    expect(classifyWorkspaceError(new APIError('BAD_REQUEST', { code: 'SOMETHING_NEW', message: 'new' }))).toBeNull()
    expect(classifyWorkspaceError(new Error('a bug'))).toBeNull()
  })

  it('maps a refusal that has only a message, as createInvitation gives for an unknown role', () => {
    expect(classifyWorkspaceError(new APIError('BAD_REQUEST', { message: 'ROLE_NOT_FOUND: nonsense' }))).toBe('invalid_role')
    expect(classifyWorkspaceError(new APIError('BAD_REQUEST', { message: 'Something else' }))).toBeNull()
  })
})

describe('Better Auth endpoints Lumen closes', () => {
  it('answers 404 to update-user, so a member cannot rename themselves', async () => {
    const { app, viewer } = await ownedWorkspace('rename')

    const response = await app.request('/v1/auth/update-user', {
      method: 'POST',
      headers: { cookie: viewer.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Someone Else' }),
    })

    expect(response.status).toBe(404)
    const [row] = await database.db.select({ name: user.name }).from(user).where(eq(user.id, viewer.accountId))
    expect(row?.name).not.toBe('Someone Else')
  })
})

describe('workspace invitation changes once the invitation is no longer pending', () => {
  // The service checks the status first, outside the transaction. These call
  // the changes directly, as a change racing another would reach them.
  function changes() {
    return createTestAuth(database.db, silentLogger).workspaces
  }

  async function invitationIn(label: string, status: 'accepted' | 'canceled' | 'rejected') {
    const owned = await ownedWorkspace(label)
    const email = `${label}-${owned.owner.accountId}@example.com`
    const invited = await betterAuth().api.createInvitation({
      headers: owned.headers,
      body: { email, role: 'viewer', organizationId: owned.workspace.id },
    })
    await database.db.update(workspaceInvitation).set({ status }).where(eq(workspaceInvitation.id, invited.id))

    return { ...owned, email, invitationId: invited.id }
  }

  async function statusOf(invitationId: string): Promise<string | undefined> {
    const [row] = await database.db.select({ status: workspaceInvitation.status }).from(workspaceInvitation).where(eq(workspaceInvitation.id, invitationId))
    return row?.status
  }

  const audit = (invitationId: string, workspaceId: string) => () =>
    ({
      action: 'workspace.invitation_cancelled',
      actor: { kind: 'operator' },
      surface: 'cli',
      workspaceId,
      targetId: invitationId,
      details: { email: 'x@example.com', reason: 'cancelled' },
    }) as const

  it('refuses to cancel an accepted invitation, which the plugin alone would allow, and writes nothing', async () => {
    const { headers, invitationId, workspace } = await invitationIn('lock-cancel', 'accepted')

    const result = await changes().cancelInvitation({ headers }, { invitationId }, audit(invitationId, workspace.id))

    expect(result).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await statusOf(invitationId)).toBe('accepted')
    expect(await auditEntriesAbout(database.db, invitationId)).toEqual([])
  })

  it('refuses to resend a cancelled invitation, and creates no new one', async () => {
    const { headers, invitationId, workspace, email } = await invitationIn('lock-resend', 'canceled')

    const result = await changes().replaceInvitation(
      { headers },
      { invitationId, workspaceId: workspace.id, email, role: 'viewer' },
      {
        cancelled: audit(invitationId, workspace.id),
        created: (created) => ({
          action: 'workspace.invitation_created',
          actor: { kind: 'operator' },
          surface: 'cli',
          workspaceId: workspace.id,
          targetId: created.invitationId,
          details: { email, role: 'viewer' },
        }),
      },
    )

    expect(result).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await database.db.select().from(workspaceInvitation).where(eq(workspaceInvitation.workspaceId, workspace.id))).toHaveLength(1)
    expect(await auditEntriesIn(database.db, workspace.id)).toEqual([])
  })

  it('refuses to accept or decline a cancelled invitation', async () => {
    const { invitationId, email, app, workspace } = await invitationIn('lock-accept', 'canceled')
    await createInvitation(database.db, { email, invitedBy: null })
    const signIn = await signInWithGoogle(app, workspaceClaims(email))
    const headers = new Headers({ cookie: signIn.jar.header() })
    const none = () =>
      ({
        action: 'workspace.invitation_accepted',
        actor: { kind: 'operator' },
        surface: 'cli',
        workspaceId: workspace.id,
        targetId: invitationId,
        details: { role: 'viewer' },
      }) as const

    expect(await changes().acceptInvitation({ headers }, { invitationId }, none)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await changes().rejectInvitation({ headers }, { invitationId }, none)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await statusOf(invitationId)).toBe('canceled')
  })
})
