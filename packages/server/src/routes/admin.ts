import type { Context } from 'hono'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, CONTRACTING_ENTITY_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import type { InvitationRow, MemberRow } from '../db/workspaceReads.ts'
import type { ContractingEntityOutcome, ContractingEntityService, ContractingEntityView } from '../services/contractingEntities.ts'
import { REVISION_NUMBER_MAX } from '../services/revisionHistory.ts'
import { revisionRedactionReasonSchema } from '../records/revisionRedaction.ts'
import type { PlatformAdminCaller, PlatformAdminRefusal, PlatformAdminService } from '../services/platformAdmin.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import { contractingEntityJson, contractingEntityRefusal } from './contractingEntities.ts'
import { accountOf, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'

/**
 * Platform admin routes under /v1/admin: thin adapters over
 * `services/platformAdmin.ts` (ADR-0005).
 *
 * Every route needs a live session (401 without one). Then anyone who is not
 * a platform admin gets 404 `not_found`, before their input is read, so the
 * answer never shows the route exists. Only then does a change made with the
 * session cookie need Lumen's own Origin, like the workspace routes.
 *
 *   GET   /v1/admin/workspaces                            every workspace, with member counts
 *   POST  /v1/admin/workspaces                            create one, with its first owner
 *   GET   /v1/admin/workspaces/:slug                      its name, members and pending invitations
 *   PATCH /v1/admin/workspaces/:slug                      rename it
 *   PUT   /v1/admin/workspaces/:slug/members/:accountId   add an account with a role, or change its role
 *   GET   /v1/admin/accounts                              every account, and addresses invited but not signed in
 *   POST  /v1/admin/accounts/invite                       invite an address to sign in
 *   POST  /v1/admin/accounts/revoke                       revoke an address's access
 *   POST  /v1/admin/accounts/reinstate                    reinstate it
 *   POST  /v1/admin/workspaces/:slug/records/:id/revisions/:revision/redact   remove one revision's content (VEL-578, ADR-0021)
 *   POST  /v1/admin/contracting-entities                  add a contracting entity (VEL-601, ADR-0025)
 *   PATCH /v1/admin/contracting-entities/:id              rename it; the key never changes
 *   POST  /v1/admin/contracting-entities/:id/archive      archive it
 *   POST  /v1/admin/contracting-entities/:id/restore      restore it
 *
 * Anyone reads the contracting entities at `/v1/contracting-entities`.
 */

export const ADMIN_PATH = '/v1/admin'

export interface AdminRouteDependencies extends SessionCheckDependencies {
  readonly admin: PlatformAdminService
  readonly contractingEntities: ContractingEntityService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

const createWorkspaceBodySchema = z
  .object({ slug: z.string().min(1).max(100), name: z.string().min(1).max(200), ownerAccountId: idSchema.optional() })
  .strict()
const renameBodySchema = z.object({ name: z.string().min(1).max(200) }).strict()
const roleBodySchema = z.object({ role: workspaceRoleSchema }).strict()
const emailBodySchema = z.object({ email: z.string().min(1).max(320) }).strict()
const redactBodySchema = z.object({ reason: revisionRedactionReasonSchema }).strict()
// The shape and a length cap, so the service never scans an oversized value. The service checks the key and name rules.
const createEntityBodySchema = z
  .object({ key: z.string().max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS), name: z.string().max(CONTRACTING_ENTITY_NAME_MAX_CHARACTERS) })
  .strict()
const renameEntityBodySchema = z.object({ name: z.string().max(CONTRACTING_ENTITY_NAME_MAX_CHARACTERS) }).strict()

/** A revision number in a path, as the record routes read it. */
const REVISION_PARAMETER_PATTERN = /^[1-9][0-9]{0,9}$/u

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const ADMIN_REFUSAL_STATUSES = {
  not_found: 404,
  invalid_slug: 400,
  invalid_name: 400,
  slug_taken: 409,
  unknown_account: 422,
  last_owner: 409,
  invalid_email: 400,
  domain_not_allowed: 422,
  revoked: 409,
  not_invited: 404,
  cannot_revoke_self: 409,
  last_platform_admin: 409,
  current_revision: 409,
  already_redacted: 409,
} as const satisfies Record<PlatformAdminRefusal, number>

function refusal(c: Context, reason: PlatformAdminRefusal): Response {
  return c.json({ error: reason }, ADMIN_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): PlatformAdminCaller {
  return { account: accountOf(c), surface: surfaceOf(c.get('credential')) }
}

function memberJson(member: MemberRow) {
  return { accountId: member.accountId, name: member.name, email: member.email, role: member.role, joinedAt: member.joinedAt.toISOString() }
}

function invitationJson(invitation: InvitationRow) {
  return { id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt.toISOString() }
}

/** 404 for anyone who is not a platform admin, before anything else about the request is looked at. */
function requirePlatformAdmin(admin: PlatformAdminService) {
  return createMiddleware<Env>(async (c, next) => {
    if (!(await admin.isPlatformAdmin(accountOf(c).id))) {
      return refusal(c, 'not_found')
    }

    await next()
  })
}

function contractingEntityResponse(c: Context, outcome: ContractingEntityOutcome<ContractingEntityView>, status: 200 | 201): Response {
  return outcome.kind === 'refused'
    ? contractingEntityRefusal(c, outcome.refusal)
    : c.json({ contractingEntity: contractingEntityJson(outcome.value) }, status)
}

/** The contracting entity routes under /v1/admin. The group's middleware has already checked the session and the admin. */
function addContractingEntityRoutes(routes: Hono<Env>, contractingEntities: ContractingEntityService): void {
  const path = `${ADMIN_PATH}/contracting-entities`

  routes.post(path, async (c) => {
    const body = await readBody(c, createEntityBodySchema)

    return body === null ? invalidRequest(c) : contractingEntityResponse(c, await contractingEntities.create(caller(c), body), 201)
  })

  routes.patch(`${path}/:id`, async (c) => {
    const body = await readBody(c, renameEntityBodySchema)

    return body === null ? invalidRequest(c) : contractingEntityResponse(c, await contractingEntities.rename(caller(c), c.req.param('id'), body.name), 200)
  })

  for (const action of ['archive', 'restore'] as const) {
    routes.post(`${path}/:id/${action}`, async (c) => contractingEntityResponse(c, await contractingEntities[action](caller(c), c.req.param('id')), 200))
  }
}

export function adminRoutes(dependencies: AdminRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { admin } = dependencies

  routes.use(
    `${ADMIN_PATH}/*`,
    noStore,
    requireSession(dependencies),
    requirePlatformAdmin(admin),
    requireSameOriginForCookies(dependencies.publicOrigin),
  )

  routes.get(`${ADMIN_PATH}/workspaces`, async (c) => {
    const outcome = await admin.listWorkspaces(caller(c))

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    const workspaces = outcome.value.map((workspace) => ({ ...workspace, createdAt: workspace.createdAt.toISOString() }))

    return c.json({ workspaces }, 200)
  })

  routes.post(`${ADMIN_PATH}/workspaces`, async (c) => {
    const body = await readBody(c, createWorkspaceBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.createWorkspace(caller(c), { slug: body.slug, name: body.name, ownerAccountId: body.ownerAccountId ?? null })

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json({ workspace: outcome.value.workspace }, outcome.value.created ? 201 : 200)
  })

  routes.get(`${ADMIN_PATH}/workspaces/:slug`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await admin.getWorkspace(caller(c), slug.data)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json(
      {
        workspace: outcome.value.workspace,
        members: outcome.value.members.map(memberJson),
        invitations: outcome.value.invitations.map(invitationJson),
      },
      200,
    )
  })

  routes.patch(`${ADMIN_PATH}/workspaces/:slug`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, renameBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.renameWorkspace(caller(c), slug.data, body.name)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ workspace: outcome.value.workspace }, 200)
  })

  routes.put(`${ADMIN_PATH}/workspaces/:slug/members/:accountId`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const accountId = idSchema.safeParse(c.req.param('accountId'))

    if (!slug.success || !accountId.success) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, roleBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.setMemberRole(caller(c), slug.data, accountId.data, body.role)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json({ result: outcome.value.kind, role: outcome.value.role }, outcome.value.kind === 'added' ? 201 : 200)
  })

  routes.get(`${ADMIN_PATH}/accounts`, async (c) => {
    const outcome = await admin.listAccounts(caller(c))

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json(
      {
        accounts: outcome.value.accounts.map((account) => ({ ...account, createdAt: account.createdAt.toISOString() })),
        invitations: outcome.value.invitations.map((invitation) => ({ ...invitation, invitedAt: invitation.invitedAt.toISOString() })),
      },
      200,
    )
  })

  routes.post(`${ADMIN_PATH}/accounts/invite`, async (c) => {
    const body = await readBody(c, emailBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.inviteToSignIn(caller(c), body.email)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json({ email: outcome.value.email }, outcome.value.created ? 201 : 200)
  })

  routes.post(`${ADMIN_PATH}/accounts/revoke`, async (c) => {
    const body = await readBody(c, emailBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.revokeAccess(caller(c), body.email)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json(outcome.value, 200)
  })

  routes.post(`${ADMIN_PATH}/workspaces/:slug/records/:id/revisions/:revision/redact`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const recordId = idSchema.safeParse(c.req.param('id'))
    const number = c.req.param('revision')

    if (!slug.success || !recordId.success || !REVISION_PARAMETER_PATTERN.test(number) || Number(number) > REVISION_NUMBER_MAX) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, redactBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.redactRevision(caller(c), {
      workspaceSlug: slug.data,
      recordId: recordId.data,
      revision: Number(number),
      reason: body.reason,
    })

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal)
    }

    return c.json({ revision: outcome.value.revision, redactedAt: outcome.value.redactedAt.toISOString() }, 200)
  })

  routes.post(`${ADMIN_PATH}/accounts/reinstate`, async (c) => {
    const body = await readBody(c, emailBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await admin.reinstateAccess(caller(c), body.email)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json(outcome.value, 200)
  })

  addContractingEntityRoutes(routes, dependencies.contractingEntities)

  return routes
}
