import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import { CLASSIFICATIONS } from '../records/classification.ts'
import { isRecordSort } from '../records/recordSorts.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { describeRecordType, listRecordTypes } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { RECORD_CURSOR_MAX_CHARACTERS } from '../services/records.ts'
import type { ListRecordsInput, PersonPage, RecordCaller, RecordRefusal, RecordService, RecordView, RecordWriteOutcome } from '../services/records.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import type { KelpieMemberService, PersonKelpieMatch } from '../services/kelpieMembers.ts'
import { REVISION_CURSOR_MAX_CHARACTERS } from '../services/revisionHistory.ts'
import type { RevisionSummaryView, RevisionView } from '../services/revisionHistory.ts'
import { isAttachmentPath } from './attachments.ts'
import { externalRefJson, refusal as externalRefRefusal } from './externalRefs.ts'
import { requireCaller, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Record routes: thin adapters over `services/records.ts`, for every type in
 * the registry. The part of the REST API (VEL-531) the record screens need.
 *
 *   GET   /v1/record-types                                 every type, without its fields
 *   GET   /v1/record-types/:name                           one type, with the JSON Schema of its fields
 *   GET   /v1/workspaces/:slug/owner-candidates            current Persons in the workspace the caller may choose as an owner
 *   GET   /v1/people/:id                                   a Person in any workspace the caller reaches, what they own,
 *                                                          whether an account matches, and their match in their own
 *                                                          workspace's Kelpie connection (VEL-561, ADR-0031)
 *   GET   /v1/workspaces/:slug/records                     a page of records; `tag=<id>` keeps those with that tag;
 *                                                          `tagName=<name>` keeps those with the tag of that name,
 *                                                          and a name with no tag answers 422 `tag_invalid`;
 *                                                          `title=<text>` keeps titles holding the text, ignoring case;
 *                                                          `sort=field:<name>` sorts on a type's sortable date field;
 *                                                          `includeHidden=true` shows a type's hidden statuses
 *   POST  /v1/workspaces/:slug/records                     create one; a page may name `parentId`
 *   GET   /v1/workspaces/:slug/records/:id                 one record, with its revision as the ETag
 *   PATCH /v1/workspaces/:slug/records/:id                 change it; needs If-Match
 *   POST  /v1/workspaces/:slug/records/:id/archive         archive it; needs If-Match
 *   POST  /v1/workspaces/:slug/records/:id/restore         restore it; needs If-Match
 *   GET   /v1/workspaces/:slug/records/:id/revisions       its history, newest first; `cursor`, `limit`
 *   GET   /v1/workspaces/:slug/records/:id/revisions/:n    one revision in full
 *   POST  /v1/workspaces/:slug/records/:id/revert          restore revision `toRevision` as a new one; needs If-Match
 *
 * Every write may carry `summary` and `sources` for the revision it makes
 * (ADR-0013): in the body of a create, a change, a revert, and of an archive
 * or restore, whose body is otherwise empty. A write from MCP must carry
 * both, or it answers 422 `provenance_required`.
 *
 * A change names the revision it was based on in `If-Match`, as the ETag a
 * read gave: `"3"`. Without it the answer is 428 `if_match_required`. A
 * record that has moved on answers 409 `stale` with the record as it is now,
 * and changes nothing (plan §9.1).
 *
 * Like the workspace routes: a live session, no caching, and a change made
 * with the session cookie must come from Lumen's origin. A workspace or record
 * the caller cannot reach answers 404, the same as one that does not exist.
 *
 * Not here: hard delete, which is for platform admins only and has no screen
 * yet.
 * TODO(VEL-531): the OpenAPI document, idempotency keys on create, and API
 * keys (VEL-542) as a credential.
 */

export const RECORD_TYPES_PATH = '/v1/record-types'
export const PEOPLE_PATH = '/v1/people'
const RECORDS_PATH = `${WORKSPACES_PATH}/:slug/records`
const OWNER_CANDIDATES_PATH = `${WORKSPACES_PATH}/:slug/owner-candidates`

export interface RecordRouteDependencies extends SessionCheckDependencies {
  readonly records: RecordService
  readonly registry: RecordTypeRegistry
  /** A Person's Kelpie matches, for the Person page (VEL-561). */
  readonly kelpieMembers: Pick<KelpieMemberService, 'matchesForPerson'>
  /** A record's external references, read with the record (VEL-564). */
  readonly externalRefs: Pick<ExternalRefService, 'list'>
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/**
 * The largest request body read. The service's own limits (a 1,000,000
 * character body, 256 KiB of fields) answer 413 `too_large` with the field
 * at fault; this only stops a far larger body from being read at all. A
 * body of 1,000,000 characters can take four bytes each, with JSON escaping
 * on top.
 */
export const RECORD_REQUEST_MAX_BYTES = 8 * 1024 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const RECORD_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  unknown_type: 422,
  invalid_title: 400,
  invalid_slug: 400,
  slug_required: 422,
  slug_taken: 409,
  invalid_status: 422,
  classification_required: 422,
  classification_not_allowed: 422,
  owner_required: 422,
  invalid_classification: 400,
  invalid_owner: 422,
  // Hard delete only, which has no route here.
  owner_in_use: 409,
  email_taken: 409,
  manager_invalid: 422,
  manager_cycle: 422,
  // Hard delete only, which has no route here.
  manager_in_use: 409,
  // Hard delete only, which has no route here.
  person_field_in_use: 409,
  classification_fixed: 422,
  too_large: 413,
  invalid_fields: 422,
  invalid_review_by: 400,
  tag_invalid: 422,
  archived: 409,
  already_archived: 409,
  not_archived: 409,
  invalid_cursor: 400,
  body_required: 422,
  invalid_parent: 422,
  // Hard delete only, which has no route here.
  page_has_children: 409,
  provenance_required: 422,
  no_change: 409,
  // A revert to a revision whose content a platform admin removed (VEL-578, ADR-0021).
  revision_redacted: 409,
  // Only a write given an abort signal can be cancelled. The routes pass none yet, so this is unused here.
  cancelled: 408,
  // Only a create with an idempotency key, which the routes do not take yet (VEL-531).
  idempotency_key_reused: 422,
} as const satisfies Record<RecordRefusal, number>

/** Codes the record routes answer with besides the service's refusals. Exported for the UI messages test. */
export const RECORD_ROUTE_ERRORS = ['stale', 'if_match_required', 'invalid_if_match', 'invalid_request'] as const

const typeNameSchema = z.string().regex(/^[a-z][a-z_]*$/u).max(100)

/**
 * The shape of a record's envelope in a body. The service checks the values
 * against the type, so this only checks each one is the right kind of JSON.
 */
const createBodySchema = z
  .object({
    type: z.string(),
    title: z.string(),
    slug: z.string().exactOptional(),
    status: z.string(),
    ownerId: z.string().nullable().exactOptional(),
    body: z.string(),
    fields: z.unknown(),
    classification: z.string().nullable().exactOptional(),
    reviewBy: z.string().nullable().exactOptional(),
    tagIds: z.array(z.string()).exactOptional(),
    parentId: z.string().nullable().exactOptional(),
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
  })
  .strict()

/** What a write may say about itself. The service checks the values. */
const provenanceBodySchema = z.object({ summary: z.string().exactOptional(), sources: z.array(z.string()).exactOptional() }).strict()

const revertBodySchema = z.object({ toRevision: z.number(), summary: z.string().exactOptional(), sources: z.array(z.string()).exactOptional() }).strict()

const revisionsQuerySchema = z
  .object({
    cursor: z.string().min(1).max(REVISION_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.string().regex(/^[0-9]{1,3}$/u).transform(Number).optional(),
  })
  .strict()

/** A revision number in a path. */
const REVISION_PARAMETER_PATTERN = /^[1-9][0-9]{0,9}$/u

/** Only what is given changes. `summary` and `sources` are about the change, not part of it. */
const changesBodySchema = z
  .object({
    summary: z.string().exactOptional(),
    sources: z.array(z.string()).exactOptional(),
    title: z.string().exactOptional(),
    slug: z.string().exactOptional(),
    status: z.string().exactOptional(),
    ownerId: z.string().nullable().exactOptional(),
    body: z.string().exactOptional(),
    fields: z.unknown().exactOptional(),
    classification: z.string().nullable().exactOptional(),
    reviewBy: z.string().nullable().exactOptional(),
    tagIds: z.array(z.string()).exactOptional(),
  })
  .strict()

/** The fixed query parameters of a list. `field.<name>` parameters are read apart from these. */
const listQuerySchema = z
  .object({
    type: z.string().max(100).optional(),
    // The service trims it and checks its length.
    title: z.string().max(500).optional(),
    status: z.string().max(100).optional(),
    owner: z.string().max(200).optional(),
    tag: z.string().max(200).optional(),
    // The service normalises it and checks its length.
    tagName: z.string().max(500).optional(),
    // A built-in sort or `field:<name>`. The service checks the type allows the field.
    sort: z.string().max(120).refine(isRecordSort).optional(),
    cursor: z.string().min(1).max(RECORD_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.string().regex(/^[0-9]{1,3}$/u).transform(Number).optional(),
    archived: z.enum(['true', 'false']).optional(),
    includeHidden: z.enum(['true', 'false']).optional(),
  })
  .strict()

const FIELD_PARAMETER_PREFIX = 'field.'

/** A strong ETag holding a revision: `"3"`. */
const IF_MATCH_PATTERN = /^"([1-9][0-9]{0,9})"$/u

export function etag(revision: number): string {
  return `"${revision}"`
}

function refusal(c: Context, reason: RecordRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, RECORD_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** A record as JSON: times as ISO 8601. */
export function recordJson(view: RecordView) {
  return {
    id: view.id,
    workspaceId: view.workspaceId,
    type: view.type,
    title: view.title,
    slug: view.slug,
    status: view.status,
    ownerId: view.ownerId,
    body: view.body,
    fields: view.fields,
    classification: view.classification,
    reviewBy: view.reviewBy,
    revision: view.revision,
    archivedAt: view.archivedAt === null ? null : view.archivedAt.toISOString(),
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
    tags: view.tags.map((tag) => ({ id: tag.id, name: tag.name, archived: tag.archived })),
  }
}

/** A revision as a history list shows it, as JSON. */
function revisionSummaryJson(view: RevisionSummaryView) {
  return {
    revision: view.revision,
    createdAt: view.createdAt.toISOString(),
    actor: {
      kind: view.actor.kind,
      accountId: view.actor.accountId,
      name: view.actor.name,
      credential: view.actor.credential === null ? null : { kind: view.actor.credential.kind, name: view.actor.credential.name, deleted: view.actor.credential.deleted },
    },
    surface: view.surface,
    summary: view.summary,
    sources: view.sources,
    revertedFrom: view.revertedFrom,
    title: view.title,
    status: view.status,
    archived: view.archived,
    redactedAt: view.redactedAt === null ? null : view.redactedAt.toISOString(),
  }
}

/** One revision in full, as JSON. */
function revisionJson(view: RevisionView) {
  return {
    ...revisionSummaryJson(view),
    slug: view.slug,
    owner: view.owner,
    body: view.body,
    fields: view.fields,
    classification: view.classification,
    reviewBy: view.reviewBy,
    tags: view.tags.map((tag) => ({ id: tag.id, name: tag.name })),
    externalRefs: view.externalRefs.map((reference) => ({
      provider: reference.provider,
      objectType: reference.objectType,
      externalId: reference.externalId,
      displayName: reference.displayName,
    })),
  }
}

/**
 * The request's JSON body checked against `schema`, where an empty body
 * counts as `{}`. For archive and restore, which need no body unless they
 * carry provenance. Null when the body is not JSON or does not match.
 */
async function readOptionalBody<Schema extends z.ZodType>(c: Context, schema: Schema): Promise<z.infer<Schema> | null> {
  const text = await c.req.text()

  if (text.trim() === '') {
    const parsed = schema.safeParse({})

    return parsed.success ? parsed.data : null
  }

  let body: unknown

  try {
    body = JSON.parse(text)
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

/** A Person's page as JSON: the record, what they own in the workspaces the caller reaches, and whether an account matches. */
function personJson(page: PersonPage, kelpie: readonly PersonKelpieMatch[]) {
  return {
    person: recordJson(page.person),
    owned: page.owned.map((owned) => ({
      id: owned.id,
      workspace: owned.workspace,
      type: owned.type,
      title: owned.title,
      status: owned.status,
      reviewBy: owned.reviewBy,
    })),
    ownedTruncated: page.ownedTruncated,
    hasAccount: page.hasAccount,
    // A connection Kelpie cannot answer for shows as unavailable in its own entry, so the page still loads.
    kelpie: kelpie.map((entry) => ({ workspace: entry.workspace, kelpieWorkspaceName: entry.kelpieWorkspaceName, match: entry.match })),
  }
}

function recordResponse(c: Context, view: RecordView, status: 200 | 201): Response {
  c.header('ETag', etag(view.revision))
  return c.json({ record: recordJson(view) }, status)
}

/** The answer to a change: the record, a refusal, or 409 `stale` with the record as it is now. */
function writeResponse(c: Context, outcome: RecordWriteOutcome<RecordView>): Response {
  switch (outcome.kind) {
    case 'ok':
      return recordResponse(c, outcome.value, 200)
    case 'stale':
      c.header('ETag', etag(outcome.current.revision))
      return c.json({ error: 'stale', record: recordJson(outcome.current) }, 409)
    case 'refused':
      return refusal(c, outcome.refusal, outcome.issues)
  }
}

type Revision = { readonly kind: 'revision'; readonly revision: number } | { readonly kind: 'response'; readonly response: Response }

/** The revision `If-Match` names, or the answer when it names none. The handbook's move reads it the same way. */
export function expectedRevision(c: Context): Revision {
  const header = c.req.header('if-match')

  if (header === undefined) {
    return { kind: 'response', response: c.json({ error: 'if_match_required' }, 428) }
  }

  const match = IF_MATCH_PATTERN.exec(header.trim())

  if (match?.[1] === undefined) {
    return { kind: 'response', response: c.json({ error: 'invalid_if_match' }, 400) }
  }

  return { kind: 'revision', revision: Number(match[1]) }
}

/** A field filter's name, as a type's schema would declare it. Rules out `__proto__` and the like. */
const FIELD_PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9_]{0,99}$/u

/**
 * The list's input from the query string, or null when it is malformed: a
 * parameter given twice, one Lumen does not know, or a bad value. Field
 * filters are `field.<name>=<value>`.
 *
 * Takes the raw pairs, not Hono's `c.req.queries()`, which builds a plain
 * object and so loses a parameter named `__proto__` without a word. Maps
 * keep every name, and `Object.fromEntries` makes each one an own key the
 * strict schema can refuse.
 */
export function listInputFromQuery(pairs: Iterable<readonly [string, string]>): ListRecordsInput | null {
  const fixed = new Map<string, string>()
  const fields = new Map<string, string>()

  for (const [name, value] of pairs) {
    const isField = name.startsWith(FIELD_PARAMETER_PREFIX)
    const key = isField ? name.slice(FIELD_PARAMETER_PREFIX.length) : name
    const target = isField ? fields : fixed

    if (target.has(key) || (isField && !FIELD_PARAMETER_NAME.test(key))) {
      return null
    }

    target.set(key, value)
  }

  const parsed = listQuerySchema.safeParse(Object.fromEntries(fixed))

  if (!parsed.success) {
    return null
  }

  const query = parsed.data

  return {
    ...(query.type === undefined ? {} : { type: query.type }),
    ...(query.title === undefined ? {} : { title: query.title }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.owner === undefined ? {} : { ownerId: query.owner }),
    ...(query.tag === undefined ? {} : { tag: query.tag }),
    ...(query.tagName === undefined ? {} : { tagName: query.tagName }),
    ...(query.sort === undefined ? {} : { sort: query.sort }),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    ...(query.archived === undefined ? {} : { includeArchived: query.archived === 'true' }),
    ...(query.includeHidden === undefined ? {} : { includeHidden: query.includeHidden === 'true' }),
    ...(fields.size === 0 ? {} : { fields: Object.fromEntries(fields) }),
  }
}

type Target = { readonly kind: 'target'; readonly slug: string; readonly id: string } | { readonly kind: 'response'; readonly response: Response }

/** The workspace slug and record id from the path. A malformed one is 404, like a missing record. */
function recordTarget(c: Context): Target {
  const slug = slugSchema.safeParse(c.req.param('slug'))
  const id = idSchema.safeParse(c.req.param('id'))

  return slug.success && id.success ? { kind: 'target', slug: slug.data, id: id.data } : { kind: 'response', response: refusal(c, 'not_found') }
}

export function recordRoutes(dependencies: RecordRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { records, registry, externalRefs } = dependencies
  const recordBodyLimit = bodyLimit({ maxSize: RECORD_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })
  // Attachments sit under the record paths, and their own routes cap a body at the attachment limit (VEL-530).
  const limitBody = createMiddleware(async (c, next) => (isAttachmentPath(c.req.path) ? next() : recordBodyLimit(c, next)))

  // `/*` also matches the bare path in Hono. Under /v1/workspaces the
  // workspace routes' checks run too; each guard runs once per request. Keys
  // reach the record routes, the type list and owner candidates. A Person's page
  // is a person's own view, so only a session reaches it.
  for (const path of [`${RECORDS_PATH}/*`, `${RECORD_TYPES_PATH}/*`, `${OWNER_CANDIDATES_PATH}/*`]) {
    routes.use(path, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }
  routes.use(`${PEOPLE_PATH}/*`, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

  routes.get(RECORD_TYPES_PATH, (c) => c.json({ types: listRecordTypes(registry) }, 200))

  routes.get(`${RECORD_TYPES_PATH}/:name`, (c) => {
    const name = typeNameSchema.safeParse(c.req.param('name'))
    const described = name.success ? describeRecordType(registry, name.data) : null

    return described === null ? refusal(c, 'not_found') : c.json({ type: described, classifications: CLASSIFICATIONS }, 200)
  })

  routes.get(OWNER_CANDIDATES_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await records.listOwnerCandidates(caller(c), slug.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ candidates: outcome.value }, 200)
  })

  routes.get(`${PEOPLE_PATH}/:recordId`, async (c) => {
    const id = idSchema.safeParse(c.req.param('recordId'))

    if (!id.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await records.getPerson(caller(c), id.data)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    // The same access as the page. A refusal here means access changed between the two reads, so the page is refused too.
    const kelpie = await dependencies.kelpieMembers.matchesForPerson(caller(c), id.data)

    return kelpie.kind === 'refused' ? refusal(c, kelpie.refusal) : c.json(personJson(outcome.value, kelpie.value), 200)
  })

  routes.get(RECORDS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const input = listInputFromQuery(new URL(c.req.url).searchParams)

    if (input === null) {
      return invalidRequest(c)
    }

    const outcome = await records.list(caller(c), slug.data, input)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    const { externalRefs } = outcome.value
    const rows = outcome.value.records.map((view) => {
      const badges = externalRefs.get(view.id)
      return badges === undefined ? recordJson(view) : { ...recordJson(view), externalRefs: badges }
    })

    return c.json({ records: rows, nextCursor: outcome.value.nextCursor }, 200)
  })

  routes.post(RECORDS_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return refusal(c, 'not_found')
    }

    const body = await readBody(c, createBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    // TODO(VEL-531): take an Idempotency-Key header and call `records.createIdempotent`, as the MCP `record_create` tool does.
    const outcome = await records.create(caller(c), slug.data, body)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : recordResponse(c, outcome.value, 201)
  })

  routes.get(`${RECORDS_PATH}/:id`, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const outcome = await records.get(caller(c), target.slug, target.id)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    const references = await externalRefs.list(caller(c), target.slug, target.id)

    if (references.kind === 'refused') {
      return externalRefRefusal(c, references)
    }

    // The record and its references in one answer, so an agent reads both together (VEL-564).
    c.header('ETag', etag(outcome.value.revision))
    return c.json({ record: { ...recordJson(outcome.value), externalRefs: references.value.refs.map(externalRefJson) } }, 200)
  })

  routes.patch(`${RECORDS_PATH}/:id`, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const revision = expectedRevision(c)

    if (revision.kind === 'response') {
      return revision.response
    }

    const body = await readBody(c, changesBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const { summary, sources, ...changes } = body
    const provenance = { ...(summary === undefined ? {} : { summary }), ...(sources === undefined ? {} : { sources }) }

    return writeResponse(c, await records.update(caller(c), target.slug, target.id, { expectedRevision: revision.revision, changes, ...provenance }))
  })

  routes.post(`${RECORDS_PATH}/:id/revert`, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const revision = expectedRevision(c)

    if (revision.kind === 'response') {
      return revision.response
    }

    const body = await readBody(c, revertBodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    return writeResponse(c, await records.revert(caller(c), target.slug, target.id, { expectedRevision: revision.revision, ...body }))
  })

  routes.get(`${RECORDS_PATH}/:id/revisions`, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const params = new URL(c.req.url).searchParams
    const query = revisionsQuerySchema.safeParse(Object.fromEntries(params))

    // A parameter given twice would lose all but one value to Object.fromEntries.
    if (!query.success || [...params.keys()].length !== new Set(params.keys()).size) {
      return invalidRequest(c)
    }

    const input = { ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }), ...(query.data.limit === undefined ? {} : { limit: query.data.limit }) }
    const outcome = await records.listRevisions(caller(c), target.slug, target.id, input)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    return c.json(
      { revisions: outcome.value.revisions.map(revisionSummaryJson), nextCursor: outcome.value.nextCursor, hiddenCount: outcome.value.hiddenCount },
      200,
    )
  })

  routes.get(`${RECORDS_PATH}/:id/revisions/:revision`, async (c) => {
    const target = recordTarget(c)
    const number = c.req.param('revision')

    if (target.kind === 'response') {
      return target.response
    }

    if (!REVISION_PARAMETER_PATTERN.test(number)) {
      return refusal(c, 'not_found')
    }

    const outcome = await records.getRevision(caller(c), target.slug, target.id, Number(number))

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ revision: revisionJson(outcome.value) }, 200)
  })

  for (const action of ['archive', 'restore'] as const) {
    routes.post(`${RECORDS_PATH}/:id/${action}`, async (c) => {
      const target = recordTarget(c)

      if (target.kind === 'response') {
        return target.response
      }

      const revision = expectedRevision(c)

      if (revision.kind === 'response') {
        return revision.response
      }

      const provenance = await readOptionalBody(c, provenanceBodySchema)

      if (provenance === null) {
        return invalidRequest(c)
      }

      return writeResponse(c, await records[action](caller(c), target.slug, target.id, { expectedRevision: revision.revision, ...provenance }))
    })
  }

  return routes
}
