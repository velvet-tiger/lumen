import type { Context } from 'hono'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import type { InvitationView, WorkspaceCaller, WorkspaceService, WorkspaceServiceRefusal } from '../services/workspaces.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import { requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'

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

// Matches the slug rule in src/web/session/session.ts.
const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(100)
const idSchema = z.string().min(1).max(200)

const roleBodySchema = z.object({ role: workspaceRoleSchema }).strict()
const invitationBodySchema = z.object({ email: z.string().min(1).max(320), role: workspaceRoleSchema }).strict()

const STATUS_BY_REFUSAL = {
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
  return c.json({ error: reason }, STATUS_BY_REFUSAL[reason])
}

function notFound(c: Context): Response {
  return refusal(c, 'not_found')
}

function caller(c: Context<Env>): WorkspaceCaller {
  return { account: c.get('account'), credentials: { headers: c.req.raw.headers }, surface: surfaceOf(c.get('credential')) }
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

/** The request's JSON body checked against `schema`, or null when it is not JSON or does not match. */
async function readBody<Schema extends z.ZodType>(c: Context, schema: Schema): Promise<z.infer<Schema> | null> {
  let body: unknown

  try {
    body = await c.req.json()
  } catch (error: unknown) {
    // Only a body that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }

  const parsed = schema.safeParse(body)

  return parsed.success ? parsed.data : null
}

function invalidRequest(c: Context): Response {
  return c.json({ error: 'invalid_request' }, 400)
}

/** Methods that change nothing. Every other method is a change. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Refuses a change made with a session cookie unless its Origin is Lumen's
 * own. A browser sends the cookie whatever page started the request, so the
 * Origin is what shows the page was Lumen's. A missing Origin, or the literal
 * "null" a sandboxed page sends, is refused too. Other credentials, such as
 * API keys (LIT-36), are not sent by browsers on their own, so they skip this.
 */
function requireSameOriginForCookies(publicOrigin: string) {
  const origin = new URL(publicOrigin).origin

  return createMiddleware<Env>(async (c, next) => {
    const isChange = !SAFE_METHODS.has(c.req.method)

    if (isChange && c.get('credential') === 'session_cookie' && c.req.header('origin') !== origin) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: 'forbidden_origin' }, 403)
    }

    await next()
  })
}

const noStore = createMiddleware(async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

export function workspaceRoutes(dependencies: WorkspaceRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { workspaces } = dependencies

  // `/*` also matches the bare path in Hono, so each prefix is registered
  // once and the middleware runs once per request.
  for (const path of [`${WORKSPACES_PATH}/*`, `${INVITATIONS_PATH}/*`]) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))
  }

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

  return routes
}
