import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import { RECORD_LINK_NOTE_MAX_CHARACTERS, REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX, REVISION_SUMMARY_MAX_CHARACTERS } from '../db/schema/index.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { LINK_CHANGE_CURSOR_MAX_CHARACTERS } from '../services/linkHistory.ts'
import type { LinkChangeFarView, LinkChangeView } from '../services/linkHistory.ts'
import type { LinkEndView, LinkRefusal, LinkService, LinkView, RecordLinks } from '../services/links.ts'
import type { RecordCaller } from '../services/records.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Link routes: thin adapters over `services/links.ts` (VEL-528, ADR-0008).
 *
 *   GET    /v1/workspaces/:slug/records/:id/links            every link touching the record, both ways
 *   POST   /v1/workspaces/:slug/records/:id/links            link the record to another
 *   DELETE /v1/workspaces/:slug/records/:id/links/:linkId    remove a link the record makes; a body is optional
 *   GET    /v1/workspaces/:slug/records/:id/link-changes     links made and removed from or to it, newest first; `cursor`, `limit`
 *   GET    /v1/link-targets?type=…                            records a link of that type could point at
 *
 * Like the record routes: a live session, no caching, and a change made with
 * the session cookie must come from Lumen's origin. A workspace, record or
 * link the caller cannot reach answers 404, the same as one that does not
 * exist. A far end the caller cannot see is a restricted record in its
 * workspace, with nothing else about it. A link from such a record has no id.
 *
 * A create, and a removal's optional JSON body, may carry `summary` and
 * `sources`, which the link's change row keeps (ADR-0018). The link changes
 * route shows them (VEL-581). A change made from a record the caller cannot
 * see has no `provenance`.
 */

export const LINK_TARGETS_PATH = '/v1/link-targets'
const LINKS_PATH = `${WORKSPACES_PATH}/:slug/records/:id/links`
const LINK_CHANGES_PATH = `${WORKSPACES_PATH}/:slug/records/:id/link-changes`

export interface LinkRouteDependencies extends SessionCheckDependencies {
  readonly links: LinkService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/**
 * The largest link body: a target id, a kind, a note, and the most
 * provenance a write may carry (ADR-0018). JSON can write one character as
 * up to six bytes (`\u0001`), so each allowed character counts six. The ids,
 * the kind and the keys fit in the margin.
 */
const JSON_BYTES_PER_CHARACTER = 6
const LINK_BODY_MARGIN_BYTES = 16 * 1024
export const LINK_REQUEST_MAX_BYTES =
  (REVISION_SUMMARY_MAX_CHARACTERS + REVISION_SOURCES_MAX * REVISION_SOURCE_MAX_CHARACTERS + RECORD_LINK_NOTE_MAX_CHARACTERS) * JSON_BYTES_PER_CHARACTER +
  LINK_BODY_MARGIN_BYTES

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const LINK_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  unknown_link_kind: 422,
  link_exists: 409,
  self_link: 422,
  archived: 409,
  unknown_type: 422,
  provenance_required: 422,
  // Only a write given an abort signal can be cancelled. The routes pass none yet, so this is unused here.
  cancelled: 408,
} as const satisfies Record<LinkRefusal, number>

/** Codes the link routes answer with besides the service's refusals. Exported for the UI messages test. */
export const LINK_ROUTE_ERRORS = ['invalid_request', 'too_large'] as const

/** The shape of a create body. The service checks the values. */
const createBodySchema = z
  .object({
    targetId: z.string(),
    kind: z.string(),
    note: z.string().nullable().exactOptional(),
    // What the change does and what it was based on (ADR-0018). Optional here; MCP needs both.
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

/** The shape of a removal body, which may be left out. The service checks the values. */
const removeBodySchema = z
  .object({
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

const targetsQuerySchema = z.object({ type: z.string().max(100) }).strict()

const linkChangesQuerySchema = z
  .object({
    cursor: z.string().min(1).max(LINK_CHANGE_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.string().regex(/^[0-9]{1,3}$/u).transform(Number).optional(),
  })
  .strict()

function refusal(c: Context, reason: LinkRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, LINK_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/**
 * A far end as JSON. Built field by field from the view, so a restricted end
 * can only ever carry its workspace, and a current Person's name.
 */
function farJson(far: LinkEndView) {
  if (far.restricted) {
    return { restricted: true, workspace: { id: far.workspace.id, slug: far.workspace.slug, name: far.workspace.name }, personName: far.personName }
  }

  return {
    restricted: false,
    id: far.id,
    workspace: { id: far.workspace.id, slug: far.workspace.slug, name: far.workspace.name },
    type: far.type,
    title: far.title,
    status: far.status,
    archived: far.archived,
  }
}

export function linkJson(link: LinkView) {
  return { id: link.id, derived: link.derived, kind: link.kind, label: link.label, direction: link.direction, note: link.note, far: farJson(link.far) }
}

/** A link change's far end as JSON: a far end as above, or that it no longer exists, with nothing else. */
function changeFarJson(far: LinkChangeFarView) {
  return far.deleted ? { deleted: true } : { deleted: false, ...farJson(far) }
}

function linkChangeJson(change: LinkChangeView) {
  const { provenance } = change

  return {
    id: change.id,
    action: change.action,
    kind: change.kind,
    label: change.label,
    direction: change.direction,
    createdAt: change.createdAt.toISOString(),
    far: changeFarJson(change.far),
    provenance:
      provenance === null
        ? null
        : {
            actor: {
              kind: provenance.actor.kind,
              accountId: provenance.actor.accountId,
              name: provenance.actor.name,
              credential: provenance.actor.credential === null ? null : { name: provenance.actor.credential.name, deleted: provenance.actor.credential.deleted },
            },
            surface: provenance.surface,
            summary: provenance.summary,
            sources: provenance.sources,
          },
  }
}

function linksJson(links: RecordLinks) {
  return { outgoing: links.outgoing.map(linkJson), incoming: links.incoming.map(linkJson), truncated: links.truncated }
}

type Target = { readonly kind: 'target'; readonly slug: string; readonly id: string } | { readonly kind: 'response'; readonly response: Response }

/** The workspace slug and record id from the path. A malformed one is 404, like a missing record. */
function recordTarget(c: Context): Target {
  const slug = slugSchema.safeParse(c.req.param('slug'))
  const id = idSchema.safeParse(c.req.param('id'))

  return slug.success && id.success ? { kind: 'target', slug: slug.data, id: id.data } : { kind: 'response', response: refusal(c, 'not_found') }
}

export function linkRoutes(dependencies: LinkRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { links } = dependencies
  const limitBody = bodyLimit({ maxSize: LINK_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  for (const path of [`${LINKS_PATH}/*`, `${LINK_CHANGES_PATH}/*`, `${LINK_TARGETS_PATH}/*`]) {
    routes.use(path, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }

  routes.get(LINK_TARGETS_PATH, async (c) => {
    const query = targetsQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams))

    if (!query.success || new URL(c.req.url).searchParams.getAll('type').length !== 1) {
      return invalidRequest(c)
    }

    const outcome = await links.listTargets(caller(c), query.data.type)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json(outcome.value, 200)
  })

  routes.get(LINKS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const outcome = await links.listForRecord(caller(c), target.slug, target.id)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json(linksJson(outcome.value), 200)
  })

  routes.get(LINK_CHANGES_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const params = new URL(c.req.url).searchParams
    const query = linkChangesQuerySchema.safeParse(Object.fromEntries(params))

    // A parameter given twice would lose all but one value to Object.fromEntries.
    if (!query.success || [...params.keys()].length !== new Set(params.keys()).size) {
      return invalidRequest(c)
    }

    const input = { ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }), ...(query.data.limit === undefined ? {} : { limit: query.data.limit }) }
    const outcome = await links.listChanges(caller(c), target.slug, target.id, input)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    return c.json({ changes: outcome.value.changes.map(linkChangeJson), nextCursor: outcome.value.nextCursor }, 200)
  })

  routes.post(LINKS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const body = await readBody(c, createBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await links.create(caller(c), target.slug, target.id, body)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ link: linkJson(outcome.value) }, 201)
  })

  routes.delete(`${LINKS_PATH}/:linkId`, async (c) => {
    const target = recordTarget(c)
    const linkId = idSchema.safeParse(c.req.param('linkId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!linkId.success) {
      return refusal(c, 'not_found')
    }

    // A removal needs no body. One that is sent must be the shape above.
    const body = (await c.req.text()) === '' ? {} : await readBody(c, removeBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await links.remove(caller(c), target.slug, target.id, linkId.data, body)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.body(null, 204)
  })

  return routes
}
