import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import type { InvitationView, ReceivedInvitationView, WorkspaceCaller, WorkspaceService, WorkspaceServiceRefusal } from '../services/workspaces.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import { accountOf, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'

/**
 * Workspace routes: thin adapters over `services/workspaces.ts`. Each one
 * needs a live session, checks its input with zod, and never lets a response
 * be cached.
 *
 * A workspace the caller cannot reach answers 404 `not_found`, the same as one
 * that does not exist, so nobody learns which workspaces exist. A malformed
 * slug or id gets that answer too.
 */

export const WORKSPACES_PATH = '/v1/workspaces'
export const INVITATIONS_PATH = '/v1/invitations'

/**
 * The paths only a signed-in person reaches: a workspace, its members and
 * invitations, and the invitations a person receives. Listed one by one, since
 * the record routes sit under the same prefix and take workspace API keys (VEL-542).
 */
const WORKSPACE_PERSON_PATHS = [
  `${WORKSPACES_PATH}/:slug`,
  `${WORKSPACES_PATH}/:slug/members`,
  `${WORKSPACES_PATH}/:slug/members/:accountId`,
  `${WORKSPACES_PATH}/:slug/invitations`,
  `${WORKSPACES_PATH}/:slug/invitations/:id`,
  `${WORKSPACES_PATH}/:slug/invitations/:id/resend`,
  INVITATIONS_PATH,
  `${INVITATIONS_PATH}/:id/accept`,
  `${INVITATIONS_PATH}/:id/decline`,
] as const

export interface WorkspaceRouteDependencies extends SessionCheckDependencies {
  readonly workspaces: WorkspaceService
  /**
   * The public origin. A change made with a session cookie must come from a
   * page on it. SameSite=Lax cookies already stop most cross-site requests;
   * this also stops one from a sibling subdomain.
   */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

const roleBodySchema = z.object({ role: workspaceRoleSchema }).strict()
const invitationBodySchema = z.object({ email: z.string().min(1).max(320), role: workspaceRoleSchema }).strict()

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const WORKSPACE_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_role: 400,
  invalid_email: 400,
  domain_not_allowed: 422,
  already_member: 409,
  already_invited: 409,
  last_owner: 409,
  limit_reached: 409,
  revoked: 409,
  email_unverified: 422,
} as const satisfies Record<WorkspaceServiceRefusal, number>

function refusal(c: Context, reason: WorkspaceServiceRefusal): Response {
  return c.json({ error: reason }, WORKSPACE_REFUSAL_STATUSES[reason])
}

function notFound(c: Context): Response {
  return refusal(c, 'not_found')
}

function caller(c: Context<Env>): WorkspaceCaller {
  return { account: accountOf(c), credentials: { headers: c.req.raw.headers }, surface: surfaceOf(c.get('credential')) }
}

interface InvitationJson {
  readonly id: string
  readonly email: string
  readonly role: InvitationView['role']
  readonly expiresAt: string
}

function invitationJson(invitation: InvitationView): InvitationJson {
  return { id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt.toISOString() }
}

function receivedInvitationJson(invitation: ReceivedInvitationView) {
  return { id: invitation.id, role: invitation.role, expiresAt: invitation.expiresAt.toISOString(), workspace: invitation.workspace }
}

export function workspaceRoutes(dependencies: WorkspaceRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { workspaces } = dependencies

  // Every path here is a signed-in person's own, so each one takes a session
  // cookie and nothing else. The paths are listed one by one, not with `/*`:
  // the record routes sit under /v1/workspaces too, and a workspace API key
  // must reach them (VEL-542). A test checks every route here refuses a key.
  for (const path of WORKSPACE_PERSON_PATHS) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))
  }

  routes.get(INVITATIONS_PATH, async (c) => {
    const invitations = await workspaces.listReceivedInvitations(caller(c))

    return c.json({ invitations: invitations.map(receivedInvitationJson) }, 200)
  })

  routes.get(`${WORKSPACES_PATH}/:slug`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return notFound(c)
    }

    const outcome = await workspaces.getWorkspace(caller(c), slug.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ workspace: outcome.value }, 200)
  })

  routes.get(`${WORKSPACES_PATH}/:slug/members`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return notFound(c)
    }

    const outcome = await workspaces.listMembers(caller(c), slug.data)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    const members = outcome.value.map((member) => ({
      accountId: member.accountId,
      name: member.name,
      email: member.email,
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
    }))

    return c.json({ members }, 200)
  })

  routes.put(`${WORKSPACES_PATH}/:slug/members/:accountId`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const accountId = idSchema.safeParse(c.req.param('accountId'))

    if (!slug.success || !accountId.success) {
      return notFound(c)
    }

    const body = await readBody(c, roleBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await workspaces.changeMemberRole(caller(c), slug.data, accountId.data, body.role)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.body(null, 204)
  })

  routes.delete(`${WORKSPACES_PATH}/:slug/members/:accountId`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const accountId = idSchema.safeParse(c.req.param('accountId'))

    if (!slug.success || !accountId.success) {
      return notFound(c)
    }

    const outcome = await workspaces.removeMember(caller(c), slug.data, accountId.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.body(null, 204)
  })

  routes.post(`${WORKSPACES_PATH}/:slug/invitations`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return notFound(c)
    }

    const body = await readBody(c, invitationBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await workspaces.invite(caller(c), slug.data, body)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json({ invitation: invitationJson(outcome.value.invitation) }, outcome.value.created ? 201 : 200)
  })

  routes.get(`${WORKSPACES_PATH}/:slug/invitations`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return notFound(c)
    }

    const outcome = await workspaces.listInvitations(caller(c), slug.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ invitations: outcome.value.map(invitationJson) }, 200)
  })

  routes.post(`${WORKSPACES_PATH}/:slug/invitations/:id/resend`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return notFound(c)
    }

    const outcome = await workspaces.resendInvitation(caller(c), slug.data, id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ invitation: invitationJson(outcome.value) }, 201)
  })

  routes.delete(`${WORKSPACES_PATH}/:slug/invitations/:id`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return notFound(c)
    }

    const outcome = await workspaces.cancelInvitation(caller(c), slug.data, id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.body(null, 204)
  })

  routes.post(`${INVITATIONS_PATH}/:id/accept`, async (c) => {
    const id = idSchema.safeParse(c.req.param('id'))

    if (!id.success) {
      return notFound(c)
    }

    const outcome = await workspaces.acceptInvitation(caller(c), id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ workspace: outcome.value }, 200)
  })

  routes.post(`${INVITATIONS_PATH}/:id/decline`, async (c) => {
    const id = idSchema.safeParse(c.req.param('id'))

    if (!id.success) {
      return notFound(c)
    }

    const outcome = await workspaces.declineInvitation(caller(c), id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.body(null, 204)
  })

  return routes
}
