import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { RecordIssue } from '../records/recordRules.ts'
import type { ApiKeyRefusal, ApiKeyService, ApiKeyView } from '../services/apiKeys.ts'
import type { Caller } from '../actor.ts'
import { accountOf, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Workspace API key routes (LIT-36, ADR-0014). Thin adapters over
 * `services/apiKeys.ts`. Only a signed-in owner reaches them, through a session
 * cookie: a key cannot manage keys.
 *
 *   GET  /v1/workspaces/:slug/api-keys                 the workspace's keys, revoked ones included
 *   POST /v1/workspaces/:slug/api-keys                 create one; the secret comes back once, here
 *   POST /v1/workspaces/:slug/api-keys/:id/revoke      disable one; its row and last use stay
 *
 * A key is used on the record, link, tag and handbook routes, with
 * `Authorization: Bearer <key>`. Those routes are not here.
 */

export const API_KEYS_PATH = `${WORKSPACES_PATH}/:slug/api-keys`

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
  for (const path of [API_KEYS_PATH, `${API_KEYS_PATH}/*`]) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }

  routes.get(API_KEYS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await apiKeys.list(caller(c), slug.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ keys: outcome.value.map(apiKeyJson) }, 200)
  })

  routes.post(API_KEYS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, createBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await apiKeys.create(caller(c), slug.data, body)

    return outcome.kind === 'refused'
      ? refusal(c, outcome.refusal, outcome.issues)
      : c.json({ key: apiKeyJson(outcome.value.key), secret: outcome.value.secret }, 201)
  })

  routes.post(`${API_KEYS_PATH}/:id/revoke`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await apiKeys.revoke(caller(c), slug.data, id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ key: apiKeyJson(outcome.value) }, 200)
  })

  return routes
}
