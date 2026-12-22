import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { KELPIE_SIGNATURE_HEADER } from '../kelpie/webhookSignature.ts'
import type { KelpieDeliveryOutcome, KelpieDeliveryRefusal, KelpieWebhookService } from '../services/kelpieWebhooks.ts'
import { noStore } from './requestRules.ts'

/**
 * The Kelpie webhook route: a thin adapter over `services/kelpieWebhooks.ts`
 * (VEL-562, ADR-0028).
 *
 *   POST /v1/kelpie/webhooks/:workspaceId   one delivery from Kelpie.
 *
 * No session, key or token: Kelpie's signature over the raw body is the
 * credential, so this route takes none of the session, origin or
 * per-credential checks the other routes take. The body is read raw, before
 * any parsing, because the signature covers those exact bytes.
 *
 * 202 for an accepted delivery, a repeat included, so Kelpie stops sending
 * it. 401 for a missing or wrong signature, 400 for a body that is not a
 * delivery, too old, or about another Kelpie workspace, and 404 for a
 * workspace with no registered webhook. Kelpie treats each non-2xx answer as
 * a failure and retries. The answers carry a code only.
 */

export const KELPIE_WEBHOOKS_PATH = '/v1/kelpie/webhooks/:workspaceId'

/** A delivery body is a few hundred bytes: ids, an event and a time. Anything near this size is not one. */
export const KELPIE_WEBHOOK_MAX_BYTES = 64 * 1024

export interface KelpieWebhookRouteDependencies {
  readonly kelpieWebhooks: KelpieWebhookService
}

/** The HTTP status for each refusal. */
export const KELPIE_DELIVERY_REFUSAL_STATUSES = {
  not_found: 404,
  bad_signature: 401,
  malformed: 400,
  stale: 400,
  wrong_workspace: 400,
} as const satisfies Record<KelpieDeliveryRefusal, number>

function answer(c: Context, outcome: KelpieDeliveryOutcome): Response {
  if (outcome.kind === 'refused') {
    return c.json({ error: outcome.refusal }, KELPIE_DELIVERY_REFUSAL_STATUSES[outcome.refusal])
  }

  return c.json({ accepted: true }, 202)
}

export function kelpieWebhookRoutes(dependencies: KelpieWebhookRouteDependencies): Hono {
  const routes = new Hono()

  routes.use(KELPIE_WEBHOOKS_PATH, noStore, bodyLimit({ maxSize: KELPIE_WEBHOOK_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }))

  routes.post(KELPIE_WEBHOOKS_PATH, async (c) => {
    const rawBody = new Uint8Array(await c.req.arrayBuffer())
    const outcome = await dependencies.kelpieWebhooks.receive({
      workspaceId: c.req.param('workspaceId'),
      rawBody,
      signature: c.req.header(KELPIE_SIGNATURE_HEADER) ?? null,
    })

    return answer(c, outcome)
  })

  return routes
}
