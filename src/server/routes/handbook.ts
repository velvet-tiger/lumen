import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { RecordIssue } from '../records/recordRules.ts'
import type { HandbookPage, HandbookRefusal, HandbookService } from '../services/handbook.ts'
import type { RecordCaller } from '../services/records.ts'
import { expectedRevision } from './records.ts'
import { requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Handbook routes: thin adapters over `services/handbook.ts` (LIT-27, ADR-0012).
 *
 *   GET  /v1/workspaces/:slug/handbook               the tree; `tag=<id>` gives the Pages with that tag
 *                                                    as a flat list by title; `archived=true` adds archived Pages
 *   POST /v1/workspaces/:slug/handbook/:id/move      move a Page; needs If-Match
 *
 * A move's body is `{ "parentId": <Page id or null>, "beforeId": <Page id or null> }`.
 * `parentId` null puts the Page at the top. `beforeId` names the sibling it
 * goes just before; null or left out puts it last. It may carry `summary`
 * and `sources` for the revision it makes, as a record change does. Like a record change, it
 * names the Page's revision in `If-Match`, and a Page that has moved on
 * answers 409 `stale` with the Page as it is now.
 *
 * A Page's content changes through the record routes. A new Page names its
 * parent there, as `parentId` on create.
 *
 * Like the record routes: a live session, no caching, and a change made with
 * the session cookie must come from Lumen's origin.
 */

const HANDBOOK_PATH = `${WORKSPACES_PATH}/:slug/handbook`

export interface HandbookRouteDependencies extends SessionCheckDependencies {
  readonly handbook: HandbookService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/**
 * A move body is two ids, a summary and up to 20 sources of 2,000
 * characters each. A character can take six bytes as escaped JSON, so this
 * leaves room for the most a valid body holds. The service checks the limits.
 */
export const HANDBOOK_REQUEST_MAX_BYTES = 256 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const HANDBOOK_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  invalid_parent: 422,
  page_cycle: 422,
  archived: 409,
  provenance_required: 422,
} as const satisfies Record<HandbookRefusal, number>

/** Codes the handbook routes answer with besides the service's refusals. Exported for the UI messages test. */
export const HANDBOOK_ROUTE_ERRORS = ['stale', 'if_match_required', 'invalid_if_match', 'invalid_request', 'too_large'] as const

const treeQuerySchema = z.object({ tag: idSchema.optional(), archived: z.enum(['true', 'false']).optional() }).strict()

const moveBodySchema = z
  .object({
    parentId: z.string().nullable(),
    beforeId: z.string().nullable().exactOptional(),
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

function refusal(c: Context, reason: HandbookRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, HANDBOOK_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { account: c.get('account'), surface: surfaceOf(c.get('credential')) }
}

function pageJson(page: HandbookPage) {
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    status: page.status,
    kind: page.kind,
    parentId: page.parentId,
    detached: page.detached,
    archived: page.archived,
    revision: page.revision,
    tags: page.tags.map((tag) => ({ id: tag.id, name: tag.name, archived: tag.archived })),
  }
}

export function handbookRoutes(dependencies: HandbookRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { handbook } = dependencies
  const limitBody = bodyLimit({ maxSize: HANDBOOK_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // `/*` also matches the bare path in Hono. requireSession runs once per request.
  routes.use(`${HANDBOOK_PATH}/*`, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

  routes.get(HANDBOOK_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const params = new URL(c.req.url).searchParams
    const query = treeQuerySchema.safeParse(Object.fromEntries(params))

    // A parameter given twice would lose all but one value to Object.fromEntries.
    if (!query.success || [...params.keys()].length !== new Set(params.keys()).size) {
      return invalidRequest(c)
    }

    const input = { ...(query.data.tag === undefined ? {} : { tag: query.data.tag }), includeArchived: query.data.archived === 'true' }
    const outcome = await handbook.readTree(caller(c), slug.data, input)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    return c.json({ pages: outcome.value.pages.map(pageJson), truncated: outcome.value.truncated }, 200)
  })

  routes.post(`${HANDBOOK_PATH}/:id/move`, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return refusal(c, 'not_found')
    }

    const revision = expectedRevision(c)

    if (revision.kind === 'response') {
      return revision.response
    }

    const body = await readBody(c, moveBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await handbook.move(caller(c), slug.data, id.data, { expectedRevision: revision.revision, ...body })

    switch (outcome.kind) {
      case 'ok':
        c.header('ETag', `"${outcome.value.revision}"`)
        return c.json({ page: pageJson(outcome.value) }, 200)
      case 'stale':
        c.header('ETag', `"${outcome.current.revision}"`)
        return c.json({ error: 'stale', page: pageJson(outcome.current) }, 409)
      case 'refused':
        return refusal(c, outcome.refusal, outcome.issues)
    }
  })

  return routes
}
