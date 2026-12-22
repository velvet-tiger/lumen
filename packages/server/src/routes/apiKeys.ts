import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { ApiKeyRefusal, ApiKeyService, ApiKeyView } from '../services/apiKeys.ts'
import { accountOf, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * API key routes (VEL-542, ADR-0015). Thin adapters over `services/apiKeys.ts`.
 * Only a signed-in person reaches them, through a session cookie: a key cannot
 * manage keys.
 *
 *   GET  /v1/api-keys                                     the caller's own keys, revoked ones included
 *   POST /v1/api-keys                                     make one; the secret comes back once, here
 *   POST /v1/api-keys/:id/revoke                          disable one of the caller's keys
 *   GET  /v1/workspaces/:slug/api-keys                    the keys of the workspace's members, for its owner
 *   POST /v1/workspaces/:slug/api-keys/:id/revoke         disable a key of a member, for its owner
 *
 * A key is used on the record, link, tag and handbook routes, with
 * `Authorization: Bearer <key>`. Those routes are not here.
 */

export const API_KEYS_PATH = '/v1/api-keys'
export const WORKSPACE_API_KEYS_PATH = `${WORKSPACES_PATH}/:slug/api-keys`

export interface ApiKeyRouteDependencies extends SessionCheckDependencies {
  readonly apiKeys: ApiKeyService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** A key body is a name and a role. Anything near this size is not one. */
export const API_KEY_REQUEST_MAX_BYTES = 4 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const API_KEY_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  no_workspace: 409,
} as const satisfies Record<ApiKeyRefusal, number>

const createBodySchema = z.record(z.string(), z.unknown())

function refusal(c: Context, reason: ApiKeyRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, API_KEY_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): Caller {
  return { actor: { kind: 'account', account: accountOf(c) }, surface: surfaceOf(c.get('credential')) }
}

/** A key as JSON: its secret is never in it, and times are ISO 8601. */
export function apiKeyJson(view: ApiKeyView) {
  return {
    id: view.id,
    accountId: view.accountId,
    personName: view.personName,
    name: view.name,
    role: view.role,
    status: view.status,
    display: view.display,
    createdAt: view.createdAt.toISOString(),
    lastUsedAt: view.lastUsedAt?.toISOString() ?? null,
    firstUsedAt: view.firstUsedAt?.toISOString() ?? null,
  }
}

export function apiKeyRoutes(dependencies: ApiKeyRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { apiKeys } = dependencies
  const limitBody = bodyLimit({ maxSize: API_KEY_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // `/*` also matches the bare path in Hono. requireSession runs once per request.
  for (const path of [API_KEYS_PATH, `${API_KEYS_PATH}/*`, WORKSPACE_API_KEYS_PATH, `${WORKSPACE_API_KEYS_PATH}/*`]) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }

  routes.get(API_KEYS_PATH, async (c) => {
    const outcome = await apiKeys.listMine(caller(c))

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ keys: outcome.value.map(apiKeyJson) }, 200)
  })

  routes.post(API_KEYS_PATH, async (c) => {
    const body = await readBody(c, createBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await apiKeys.createMine(caller(c), body)

    return outcome.kind === 'refused'
      ? refusal(c, outcome.refusal, outcome.issues)
      : c.json({ key: apiKeyJson(outcome.value.key), secret: outcome.value.secret }, 201)
  })

  routes.post(`${API_KEYS_PATH}/:id/revoke`, async (c) => {
    const id = idSchema.safeParse(c.req.param('id'))

    if (!id.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await apiKeys.revokeMine(caller(c), id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ key: apiKeyJson(outcome.value) }, 200)
  })

  routes.get(WORKSPACE_API_KEYS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await apiKeys.listForWorkspace(caller(c), slug.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ keys: outcome.value.map(apiKeyJson) }, 200)
  })

  routes.post(`${WORKSPACE_API_KEYS_PATH}/:id/revoke`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await apiKeys.revokeInWorkspace(caller(c), slug.data, id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ key: apiKeyJson(outcome.value) }, 200)
  })

  return routes
}
