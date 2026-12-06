import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import { REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX, REVISION_SUMMARY_MAX_CHARACTERS } from '../db/schema/index.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type {
  ExternalRefChange,
  ExternalRefContacts,
  ExternalRefOutcome,
  ExternalRefRefusal,
  ExternalRefService,
  ExternalRefView,
  ExternalRefWriteOutcome,
  ExternalSearchResults,
  RecordExternalRefs,
} from '../services/externalRefs.ts'
import type { RecordCaller } from '../services/records.ts'
import { etag, expectedRevision, recordJson } from './records.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * External reference routes: thin adapters over `services/externalRefs.ts`
 * (VEL-557, ADR-0026).
 *
 *   GET    /v1/workspaces/:slug/records/:id/external-refs                 the record's references, and the kinds its type takes
 *   POST   /v1/workspaces/:slug/records/:id/external-refs                 add one, with `If-Match`
 *   DELETE /v1/workspaces/:slug/records/:id/external-refs/:refId          remove one, with `If-Match`; a body is optional
 *   POST   /v1/workspaces/:slug/records/:id/external-refs/:refId/refresh  update one's snapshot from its provider
 *   GET    /v1/workspaces/:slug/records/:id/external-refs/search          search a provider for items to add (VEL-558),
 *                                                                          with `provider`, `objectType` and `q`
 *   GET    /v1/workspaces/:slug/records/:id/external-refs/:refId/contacts        the people at the item, read live (VEL-559)
 *
 * Like the record routes: a live session or an API key, no caching, and a
 * change made with the session cookie must come from Lumen's origin. A
 * workspace, record or reference the caller cannot reach answers 404.
 *
 * Adding and removing change the record: each names its revision in
 * `If-Match` and answers with the new one as the ETag. A stale revision
 * answers 409 `stale_revision` with the record as it is now. A refresh is a
 * cache update and takes no `If-Match`. A search changes nothing and stores
 * nothing; it needs editor or owner, like an add. A contacts read (VEL-559)
 * lists the people at a reference's item, live, for any role that reads the
 * record. Nothing is stored.
 *
 * When the provider cannot answer, the answer is 424 with the provider's
 * reason and a message for a person. Never 5xx: the outside system failed,
 * not Lumen. No answer ever carries a provider's credentials.
 */

const EXTERNAL_REFS_PATH = `${WORKSPACES_PATH}/:slug/records/:id/external-refs`

export interface ExternalRefRouteDependencies extends SessionCheckDependencies {
  readonly externalRefs: ExternalRefService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/**
 * The largest body: an address, the provider and object type, and the most
 * provenance a write may carry. JSON can write one character as up to six
 * bytes, so each allowed character counts six. The rest fits in the margin.
 */
const JSON_BYTES_PER_CHARACTER = 6
const BODY_MARGIN_BYTES = 32 * 1024
export const EXTERNAL_REF_REQUEST_MAX_BYTES =
  (REVISION_SUMMARY_MAX_CHARACTERS + REVISION_SOURCES_MAX * REVISION_SOURCE_MAX_CHARACTERS) * JSON_BYTES_PER_CHARACTER + BODY_MARGIN_BYTES

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const EXTERNAL_REF_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  invalid_address: 422,
  object_type_not_allowed: 422,
  not_connected: 409,
  external_not_found: 422,
  // Below 500 on purpose: the outside system failed, and the UI treats a 5xx as Lumen's own fault.
  external_unavailable: 424,
  duplicate: 409,
  too_many: 409,
  archived: 409,
  provenance_required: 422,
  search_not_supported: 422,
  too_many_of_kind: 409,
  contacts_not_supported: 422,
} as const satisfies Record<ExternalRefRefusal, number>

/** Codes these routes answer with besides the service's refusals. Exported for the UI messages test. */
export const EXTERNAL_REF_ROUTE_ERRORS = ['invalid_request', 'too_large', 'if_match_required', 'invalid_if_match', 'stale_revision'] as const

/** The shape of an add body. The service checks the values. */
const addBodySchema = z
  .object({
    provider: z.string(),
    objectType: z.string().exactOptional(),
    address: z.string(),
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

/** The query string of a search. The service checks the values. */
const searchQuerySchema = z.object({ provider: z.string(), objectType: z.string(), q: z.string() })

/** The shape of a removal body, which may be left out. */
const removeBodySchema = z
  .object({
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

type Refused = Extract<ExternalRefOutcome<unknown>, { readonly kind: 'refused' }>

/** The answer for a refused reference change or read, with the status its refusal names. */
export function refusal(c: Context, outcome: Pick<Refused, 'refusal' | 'issues' | 'unavailable'>): Response {
  const body: { error: ExternalRefRefusal; issues?: readonly RecordIssue[]; reason?: string; message?: string } = { error: outcome.refusal }

  if (outcome.issues.length > 0) {
    body.issues = outcome.issues
  }

  if (outcome.unavailable !== null) {
    body.reason = outcome.unavailable.reason
    body.message = outcome.unavailable.message
  }

  return c.json(body, EXTERNAL_REF_REFUSAL_STATUSES[outcome.refusal])
}

function notFound(c: Context): Response {
  return refusal(c, { refusal: 'not_found', issues: [], unavailable: null })
}

function caller(c: Context<Env>): RecordCaller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** A reference as JSON: times as ISO 8601. Built field by field, so nothing else can reach an answer. */
export function externalRefJson(ref: ExternalRefView) {
  return {
    id: ref.id,
    provider: ref.provider,
    providerDisplayName: ref.providerDisplayName,
    objectType: ref.objectType,
    label: ref.label,
    externalId: ref.externalId,
    displayName: ref.displayName,
    summary: ref.summary,
    status: ref.status,
    url: ref.url,
    goneAt: ref.goneAt?.toISOString() ?? null,
    refreshedAt: ref.refreshedAt.toISOString(),
    createdAt: ref.createdAt.toISOString(),
  }
}

function refsJson(refs: RecordExternalRefs) {
  return {
    refs: refs.refs.map(externalRefJson),
    declared: refs.declared.map((declaration) => ({
      provider: declaration.provider,
      providerDisplayName: declaration.providerDisplayName,
      objectType: declaration.objectType,
      objectTypeDisplayName: declaration.objectTypeDisplayName,
      label: declaration.label,
      limit: declaration.limit ?? null,
      searchable: declaration.searchable,
      contacts: declaration.contacts,
    })),
  }
}

/** The people at a reference's item as JSON. Built field by field, so nothing else can reach an answer. */
function contactsJson(result: ExternalRefContacts) {
  return {
    contacts: result.contacts.map((contact) => ({
      externalId: contact.externalId,
      name: contact.name,
      email: contact.email,
      titles: contact.titles,
      url: contact.url,
    })),
    truncated: result.truncated,
  }
}

/** Search results as JSON. Built field by field, so nothing else can reach an answer. */
function searchJson(results: ExternalSearchResults) {
  return {
    items: results.items.map((item) => ({
      externalId: item.externalId,
      displayName: item.displayName,
      description: item.description,
      detail: item.detail,
      alreadyLinked: item.alreadyLinked,
    })),
    createUrl: results.createUrl,
  }
}

/** The answer to an add or a removal: the reference and the record's new revision, a refusal, or 409 with the record as it is now. */
function writeResponse(c: Context, outcome: ExternalRefWriteOutcome<ExternalRefChange>, status: 200 | 201): Response {
  switch (outcome.kind) {
    case 'ok':
      c.header('ETag', etag(outcome.value.revision))
      return c.json({ ref: externalRefJson(outcome.value.ref), revision: outcome.value.revision }, status)
    case 'stale':
      c.header('ETag', etag(outcome.current.revision))
      return c.json({ error: 'stale_revision', record: recordJson(outcome.current) }, 409)
    case 'refused':
      return refusal(c, outcome)
  }
}

type Target = { readonly kind: 'target'; readonly slug: string; readonly id: string } | { readonly kind: 'response'; readonly response: Response }

/** The workspace slug and record id from the path. A malformed one is 404, like a missing record. */
function recordTarget(c: Context): Target {
  const slug = slugSchema.safeParse(c.req.param('slug'))
  const id = idSchema.safeParse(c.req.param('id'))

  return slug.success && id.success ? { kind: 'target', slug: slug.data, id: id.data } : { kind: 'response', response: notFound(c) }
}

export function externalRefRoutes(dependencies: ExternalRefRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { externalRefs } = dependencies
  const limitBody = bodyLimit({ maxSize: EXTERNAL_REF_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  routes.use(`${EXTERNAL_REFS_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

  routes.get(EXTERNAL_REFS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const outcome = await externalRefs.list(caller(c), target.slug, target.id)

    return outcome.kind === 'refused' ? refusal(c, outcome) : c.json(refsJson(outcome.value), 200)
  })

  // Registered before the routes under `/:refId`, though only those with other methods share its shape.
  routes.get(`${EXTERNAL_REFS_PATH}/search`, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const query = searchQuerySchema.safeParse({ provider: c.req.query('provider'), objectType: c.req.query('objectType'), q: c.req.query('q') })

    if (!query.success) {
      return invalidRequest(c)
    }

    const outcome = await externalRefs.search(caller(c), target.slug, target.id, { provider: query.data.provider, objectType: query.data.objectType, query: query.data.q })

    return outcome.kind === 'refused' ? refusal(c, outcome) : c.json(searchJson(outcome.value), 200)
  })

  // The people at an item, read live (VEL-559). Any role that reads the record may read them.
  routes.get(`${EXTERNAL_REFS_PATH}/:refId/contacts`, async (c) => {
    const target = recordTarget(c)
    const refId = idSchema.safeParse(c.req.param('refId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!refId.success) {
      return notFound(c)
    }

    const outcome = await externalRefs.contacts(caller(c), target.slug, target.id, refId.data)

    return outcome.kind === 'refused' ? refusal(c, outcome) : c.json(contactsJson(outcome.value), 200)
  })

  routes.post(EXTERNAL_REFS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const revision = expectedRevision(c)

    if (revision.kind === 'response') {
      return revision.response
    }

    const body = await readBody(c, addBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await externalRefs.add(caller(c), target.slug, target.id, { ...body, expectedRevision: revision.revision })

    return writeResponse(c, outcome, 201)
  })

  routes.delete(`${EXTERNAL_REFS_PATH}/:refId`, async (c) => {
    const target = recordTarget(c)
    const refId = idSchema.safeParse(c.req.param('refId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!refId.success) {
      return notFound(c)
    }

    const revision = expectedRevision(c)

    if (revision.kind === 'response') {
      return revision.response
    }

    // A removal needs no body. One that is sent must be the shape above.
    const body = (await c.req.text()) === '' ? {} : await readBody(c, removeBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await externalRefs.remove(caller(c), target.slug, target.id, refId.data, { ...body, expectedRevision: revision.revision })

    return writeResponse(c, outcome, 200)
  })

  routes.post(`${EXTERNAL_REFS_PATH}/:refId/refresh`, async (c) => {
    const target = recordTarget(c)
    const refId = idSchema.safeParse(c.req.param('refId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!refId.success) {
      return notFound(c)
    }

    const outcome = await externalRefs.refresh(caller(c), target.slug, target.id, refId.data)

    return outcome.kind === 'refused' ? refusal(c, outcome) : c.json({ ref: externalRefJson(outcome.value.ref), result: outcome.value.result }, 200)
  })

  return routes
}
