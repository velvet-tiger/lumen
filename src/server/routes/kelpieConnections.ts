import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { KelpieConnectionService, KelpieConnectionView, KelpieOutcome, KelpieRefusal } from '../services/kelpieConnections.ts'
import type { KelpieMemberService } from '../services/kelpieMembers.ts'
import { requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Kelpie connection routes: thin adapters over `services/kelpieConnections.ts`
 * (VEL-556, ADR-0024).
 *
 *   GET    /v1/workspaces/:slug/kelpie        the connection's status. Never the key.
 *   PUT    /v1/workspaces/:slug/kelpie        connect, or change: { baseUrl, apiKey }. Then a check runs.
 *   POST   /v1/workspaces/:slug/kelpie/test   check the saved key again.
 *   DELETE /v1/workspaces/:slug/kelpie        remove the saved key. The address stays.
 *   GET    /v1/workspaces/:slug/kelpie/member-matches  current Persons and Kelpie members with no match (VEL-561).
 *                                            Persons by id and name only. Read live; nothing is stored.
 *
 * Owners only, and a session cookie only. A workspace API key never reaches
 * these paths (ADR-0014). A workspace the caller cannot reach answers 404.
 */

export const KELPIE_PATH = `${WORKSPACES_PATH}/:slug/kelpie`
const KELPIE_TEST_PATH = `${KELPIE_PATH}/test`
export const KELPIE_MEMBER_MATCHES_PATH = `${KELPIE_PATH}/member-matches`

export interface KelpieRouteDependencies extends SessionCheckDependencies {
  readonly kelpie: KelpieConnectionService
  readonly kelpieMembers: Pick<KelpieMemberService, 'unmatched'>
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** A connect body is an address and a key. Anything near this size is not one. */
export const KELPIE_REQUEST_MAX_BYTES = 4 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const KELPIE_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  invalid_address: 400,
  invalid_key: 400,
  not_connected: 409,
} as const satisfies Record<KelpieRefusal, number>

const connectBodySchema = z.object({ baseUrl: z.string(), apiKey: z.string() }).strict()

function refusal(c: Context, reason: KelpieRefusal): Response {
  return c.json({ error: reason }, KELPIE_REFUSAL_STATUSES[reason])
}

function caller(c: Context<{ Variables: SessionVariables }>): Caller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** A connection as JSON: times as ISO 8601. The key is never here, only its last four characters. */
export function kelpieJson(view: KelpieConnectionView) {
  return {
    status: view.status,
    baseUrl: view.baseUrl,
    keyLastFour: view.keyLastFour,
    kelpieWorkspace: view.kelpieWorkspace,
    lastError: view.lastError,
    lastCheckedAt: view.lastCheckedAt === null ? null : view.lastCheckedAt.toISOString(),
    webhookStatus: view.webhookStatus,
    webhookFailure: view.webhookFailure,
  }
}

function answer(c: Context, outcome: KelpieOutcome<KelpieConnectionView>): Response {
  return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ kelpie: kelpieJson(outcome.value) }, 200)
}

/** The workspace slug from the path. A malformed one is 404, like a workspace that does not exist. */
function slugOf(c: Context): string | null {
  const slug = slugSchema.safeParse(c.req.param('slug'))

  return slug.success ? slug.data : null
}

export function kelpieRoutes(dependencies: KelpieRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { kelpie } = dependencies
  const limitBody = bodyLimit({ maxSize: KELPIE_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // Each path takes a session cookie and nothing else. The paths are listed one
  // by one, not with `/*`, because the record routes sit under the same prefix
  // and take a workspace key (VEL-542). A test checks every route here refuses a key.
  for (const path of [KELPIE_PATH, KELPIE_TEST_PATH, KELPIE_MEMBER_MATCHES_PATH]) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }

  routes.get(KELPIE_PATH, async (c) => {
    const slug = slugOf(c)

    return slug === null ? refusal(c, 'not_found') : answer(c, await kelpie.read(caller(c), slug))
  })

  routes.put(KELPIE_PATH, async (c) => {
    const slug = slugOf(c)

    if (slug === null) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, connectBodySchema)

    return body === null ? invalidRequest(c) : answer(c, await kelpie.connect(caller(c), slug, body))
  })

  routes.post(KELPIE_TEST_PATH, async (c) => {
    const slug = slugOf(c)

    return slug === null ? refusal(c, 'not_found') : answer(c, await kelpie.test(caller(c), slug))
  })

  routes.get(KELPIE_MEMBER_MATCHES_PATH, async (c) => {
    const slug = slugOf(c)

    if (slug === null) {
      return refusal(c, 'not_found')
    }

    const outcome = await dependencies.kelpieMembers.unmatched(caller(c), slug)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal) : c.json({ matches: outcome.value }, 200)
  })

  routes.delete(KELPIE_PATH, async (c) => {
    const slug = slugOf(c)

    return slug === null ? refusal(c, 'not_found') : answer(c, await kelpie.disconnect(caller(c), slug))
  })

  return routes
}
