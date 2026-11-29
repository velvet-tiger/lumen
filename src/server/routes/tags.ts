import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { RecordIssue } from '../records/recordRules.ts'
import type { RecordCaller } from '../services/records.ts'
import type { TagOutcome, TagRefusal, TagService, TagView } from '../services/tags.ts'
import { requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Tag routes: thin adapters over `services/tags.ts` (LIT-23, ADR-0009).
 *
 *   GET    /v1/workspaces/:slug/tags                  the workspace's tags; `archived=true` adds archived ones
 *   POST   /v1/workspaces/:slug/tags                  create one
 *   PATCH  /v1/workspaces/:slug/tags/:id              rename it
 *   POST   /v1/workspaces/:slug/tags/:id/archive      archive it
 *   POST   /v1/workspaces/:slug/tags/:id/restore      restore it
 *   DELETE /v1/workspaces/:slug/tags/:id              delete it, when no record carries it
 *
 * A record's tags change through the record routes, with `tagIds`.
 *
 * Like the record routes: a live session, no caching, and a change made with
 * the session cookie must come from Lumen's origin. A workspace or tag the
 * caller cannot reach answers 404, the same as one that does not exist. A
 * rename needs no `If-Match`: a tag is one name, and the last rename wins.
 */

const TAGS_PATH = `${WORKSPACES_PATH}/:slug/tags`

export interface TagRouteDependencies extends SessionCheckDependencies {
  readonly tags: TagService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** A tag body is one short name. Anything near this size is not one. */
export const TAG_REQUEST_MAX_BYTES = 4 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const TAG_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  tag_name_taken: 409,
  tag_limit_reached: 409,
  tag_in_use: 409,
  already_archived: 409,
  not_archived: 409,
} as const satisfies Record<TagRefusal, number>

/** Codes the tag routes answer with besides the service's refusals. Exported for the UI messages test. */
export const TAG_ROUTE_ERRORS = ['invalid_request', 'too_large'] as const

/** The shape of a create or rename body. The service checks the name. */
const nameBodySchema = z.object({ name: z.string() }).strict()

const listQuerySchema = z.object({ archived: z.enum(['true', 'false']).optional() }).strict()

function refusal(c: Context, reason: TagRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, TAG_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { account: c.get('account'), surface: surfaceOf(c.get('credential')) }
}

/** A tag as JSON: times as ISO 8601. */
export function tagJson(view: TagView) {
  return {
    id: view.id,
    workspaceId: view.workspaceId,
    name: view.name,
    archived: view.archived,
    records: view.records,
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
  }
}

function tagResponse(c: Context, outcome: TagOutcome<TagView>, status: 200 | 201): Response {
  return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ tag: tagJson(outcome.value) }, status)
}

type Target = { readonly kind: 'target'; readonly slug: string; readonly id: string } | { readonly kind: 'response'; readonly response: Response }

/** The workspace slug and tag id from the path. A malformed one is 404, like a missing tag. */
function tagTarget(c: Context): Target {
  const slug = slugSchema.safeParse(c.req.param('slug'))
  const id = idSchema.safeParse(c.req.param('id'))

  return slug.success && id.success ? { kind: 'target', slug: slug.data, id: id.data } : { kind: 'response', response: refusal(c, 'not_found') }
}

export function tagRoutes(dependencies: TagRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { tags } = dependencies
  const limitBody = bodyLimit({ maxSize: TAG_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // `/*` also matches the bare path in Hono. requireSession runs once per request.
  routes.use(`${TAGS_PATH}/*`, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

  routes.get(TAGS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const params = new URL(c.req.url).searchParams
    const query = listQuerySchema.safeParse(Object.fromEntries(params))

    if (!query.success || params.getAll('archived').length > 1) {
      return invalidRequest(c)
    }

    const outcome = await tags.list(caller(c), slug.data, { includeArchived: query.data.archived === 'true' })

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ tags: outcome.value.map(tagJson) }, 200)
  })

  routes.post(TAGS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, nameBodySchema)

    return body === null ? invalidRequest(c) : tagResponse(c, await tags.create(caller(c), slug.data, body), 201)
  })

  routes.patch(`${TAGS_PATH}/:id`, async (c) => {
    const target = tagTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const body = await readBody(c, nameBodySchema)

    return body === null ? invalidRequest(c) : tagResponse(c, await tags.rename(caller(c), target.slug, target.id, body), 200)
  })

  for (const action of ['archive', 'restore'] as const) {
    routes.post(`${TAGS_PATH}/:id/${action}`, async (c) => {
      const target = tagTarget(c)

      return target.kind === 'response' ? target.response : tagResponse(c, await tags[action](caller(c), target.slug, target.id), 200)
    })
  }

  routes.delete(`${TAGS_PATH}/:id`, async (c) => {
    const target = tagTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const outcome = await tags.remove(caller(c), target.slug, target.id)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.body(null, 204)
  })

  return routes
}
