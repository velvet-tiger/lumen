import { z } from 'zod'

import { callApi, callApiFor } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'

/**
 * The record routes the UI uses (`packages/server/src/routes/records.ts`): the same
 * ones an agent uses. Nothing here knows any type. Each screen asks the
 * types route what a type's statuses and fields are.
 */

/**
 * Where each item of a record's page and form goes (VEL-649): sections of
 * one to three columns of item ids. The server always sends one, the type's
 * own or the default, and it places every item the type has exactly once.
 */
const recordLayoutSchema = z.object({
  sections: z
    .array(
      z
        .object({
          heading: z.string().min(1).optional(),
          columns: z.array(z.array(z.string().min(1)).readonly()).min(1).max(3).readonly(),
          // Each column's share of the width, left to right. Absent for equal widths.
          widths: z.array(z.number().int().min(1).max(4)).readonly().optional(),
        })
        .refine((section) => section.widths === undefined || section.widths.length === section.columns.length, { message: 'one width per column' }),
    )
    .min(1)
    .readonly(),
  // Where the form's change notes and buttons go. Absent: under the layout.
  formActions: z.enum(['below', 'column']).optional(),
})

export type RecordLayout = Readonly<z.infer<typeof recordLayoutSchema>>

const recordTypeSchema = z.object({
  name: z.string().min(1),
  statuses: z.array(z.string().min(1)).min(1).readonly(),
  reviewIntervalMonths: z.number().int().positive(),
  // An integer field whose months, when set, replace `reviewIntervalMonths` for a new record, such as a Control's "Review every".
  reviewIntervalField: z.string().min(1).nullable(),
  hasClassification: z.boolean(),
  // Every record of the type carries this one, such as a Person's personal information.
  fixedClassification: z.string().min(1).nullable(),
  ownerRequired: z.boolean(),
  links: z.array(z.object({ kind: z.string(), targetType: z.string(), label: z.string().min(1), inverseLabel: z.string().min(1) })).readonly(),
  // Date fields a list may sort on, as `field:<key>`.
  sortableDateFields: z.array(z.string().min(1)).readonly(),
  // The order the list opens in when the person has saved none.
  defaultSort: z.string().refine(isRecordSort),
  // Fields the list shows as columns, in order.
  listColumns: z.array(z.string().min(1)).readonly(),
  // Statuses the list leaves out unless asked, such as an ended vendor.
  hiddenStatuses: z.array(z.string().min(1)).readonly(),
  // Statuses only editors and owners see, such as a draft page.
  editorOnlyStatuses: z.array(z.string().min(1)).readonly(),
  // The body must hold something, as a page's must.
  bodyRequired: z.boolean(),
  acceptsAttachments: z.boolean(),
  // The kinds of outside item the type points at, such as a Kelpie company (ADR-0026).
  externalRefs: z
    .array(
      z.object({
        provider: z.string().min(1),
        providerDisplayName: z.string().min(1),
        objectType: z.string().min(1),
        objectTypeDisplayName: z.string().min(1),
        label: z.string().min(1),
        // The provider can search for items, so the panel offers a picker (VEL-558).
        searchable: z.boolean(),
        // The most references of this kind one record may hold. Absent or null for the record-wide limit alone (VEL-559).
        limit: z.number().int().positive().nullish(),
        // The provider can list the people at items of this kind, so the panel shows them (VEL-559).
        contacts: z.boolean(),
      }),
    )
    .readonly(),
  layout: recordLayoutSchema,
  // Read into controls by fieldControls.ts, which refuses what it cannot show.
  fieldsSchema: z.record(z.string(), z.unknown()),
})

const describedSchema = z.object({ type: recordTypeSchema, classifications: z.array(z.string().min(1)).readonly() })

export type RecordType = Readonly<z.infer<typeof recordTypeSchema>>
export type RecordLinkDeclaration = RecordType['links'][number]
export type DescribedType = Readonly<z.infer<typeof describedSchema>>

export const recordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  type: z.string().min(1),
  title: z.string(),
  slug: z.string(),
  status: z.string(),
  ownerId: z.string().nullable(),
  body: z.string(),
  fields: z.record(z.string(), z.unknown()),
  classification: z.string().nullable(),
  reviewBy: z.string().nullable(),
  revision: z.number().int().positive(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  // By name. An archived tag stays on the records that have it.
  tags: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), archived: z.boolean() })).readonly(),
})

export type LumenRecord = Readonly<z.infer<typeof recordSchema>>
export type RecordTag = LumenRecord['tags'][number]

const oneSchema = z.object({ record: recordSchema })
/** One record as its page reads it. The answer also holds its external references, and the page needs to know if there are any. */
const readRecordSchema = z.object({ record: recordSchema.extend({ externalRefs: z.array(z.unknown()).readonly().optional() }) })

/** A record, and whether it holds a reference to an item in an outside system. */
export type ReadRecord = LumenRecord & { readonly holdsExternalRefs: boolean }

/** What a list row shows of one external reference, from its stored snapshot. */
const externalRefBadgeSchema = z.object({ provider: z.string().min(1), objectType: z.string().min(1), displayName: z.string().min(1), gone: z.boolean() })

// A row of a type that declares external references also carries them.
const listedRecordSchema = recordSchema.extend({ externalRefs: z.array(externalRefBadgeSchema).readonly().optional() })
const pageSchema = z.object({ records: z.array(listedRecordSchema).readonly(), nextCursor: z.string().nullable() })

export type ExternalRefBadge = Readonly<z.infer<typeof externalRefBadgeSchema>>
export type ListedRecord = Readonly<z.infer<typeof listedRecordSchema>>
export type RecordPage = Readonly<z.infer<typeof pageSchema>>

const candidateSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  workspace: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }),
})

const candidatesSchema = z.object({ candidates: z.array(candidateSchema).readonly() })

export type OwnerCandidate = Readonly<z.infer<typeof candidateSchema>>

const ownedRecordSchema = z.object({
  id: z.string().min(1),
  workspace: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }),
  type: z.string().min(1),
  title: z.string(),
  status: z.string(),
  reviewBy: z.string().nullable(),
})

// A Person's match in one Kelpie connection (VEL-561). Read live on each request, never stored.
const personKelpieMatchSchema = z.object({
  workspace: z.object({ slug: z.string().min(1), name: z.string().min(1) }),
  kelpieWorkspaceName: z.string().min(1).nullable(),
  match: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('matched'), member: z.object({ name: z.string(), role: z.string().nullable() }) }),
    z.object({ kind: z.literal('no_match') }),
    z.object({ kind: z.literal('ambiguous') }),
    z.object({ kind: z.literal('unavailable'), reason: z.string(), message: z.string() }),
  ]),
})

const personPageSchema = z.object({
  person: recordSchema,
  owned: z.array(ownedRecordSchema).readonly(),
  ownedTruncated: z.boolean(),
  hasAccount: z.boolean(),
  // Left out by an instance without Kelpie (VEL-763).
  kelpie: z.array(personKelpieMatchSchema).readonly().optional(),
})

/** A Person's match in their own workspace's Kelpie connection, given to that workspace's owners only (ADR-0031). */
export type PersonKelpieMatch = Readonly<z.infer<typeof personKelpieMatchSchema>>

export type OwnedRecord = Readonly<z.infer<typeof ownedRecordSchema>>
/** A Person, what they own in the workspaces the person reaches, whether a member of their workspace signs in with their address, and their Kelpie match. */
export type PersonPage = Readonly<z.infer<typeof personPageSchema>>

/** One problem the server found with a field, such as `fields.summary`. */
const issueSchema = z.object({ path: z.string(), message: z.string() })

export type RecordIssue = Readonly<z.infer<typeof issueSchema>>

const issuesBodySchema = z.object({ issues: z.array(issueSchema).readonly() })
const staleBodySchema = z.object({ error: z.literal('stale'), record: recordSchema })

/**
 * The built-in sorts the list route takes, for every type. A type adds a
 * sort for each of its sortable date fields, as `field:<key>`
 * (`packages/server/src/records/recordSorts.ts`, kept in step by a test).
 */
export const RECORD_SORTS = ['updated', 'title', 'review_by'] as const
export type BuiltInRecordSort = (typeof RECORD_SORTS)[number]
export type RecordSort = BuiltInRecordSort | `field:${string}`

const FIELD_SORT_PREFIX = 'field:'
const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,99}$/u

export function isBuiltInRecordSort(value: string): value is BuiltInRecordSort {
  return RECORD_SORTS.some((sort) => sort === value)
}

/** The field a `field:<key>` sort names, or null for a built-in sort or anything malformed. */
export function fieldSortKey(value: string): string | null {
  if (!value.startsWith(FIELD_SORT_PREFIX)) {
    return null
  }

  const key = value.slice(FIELD_SORT_PREFIX.length)

  return FIELD_KEY_PATTERN.test(key) ? key : null
}

export function isRecordSort(value: string): value is RecordSort {
  return isBuiltInRecordSort(value) || fieldSortKey(value) !== null
}

/** The sort by a date field. */
export function fieldSort(key: string): RecordSort {
  return `${FIELD_SORT_PREFIX}${key}`
}

/** Every sort a type's list offers: the built-in ones, then one for each sortable date field. */
export function sortsFor(type: Pick<RecordType, 'sortableDateFields'>): readonly RecordSort[] {
  return [...RECORD_SORTS, ...type.sortableDateFields.map(fieldSort)]
}

export interface RecordListQuery {
  readonly type: string
  readonly status: string | null
  readonly ownerId: string | null
  /** Only records with this tag. */
  readonly tagId: string | null
  /** Typed fields that must equal these values. */
  readonly fields: Readonly<Record<string, string>>
  readonly sort: RecordSort
  readonly includeArchived: boolean
  /** Show the type's hidden statuses too. A status filter shows its status either way. */
  readonly includeHidden: boolean
  readonly cursor: string | null
}

/** What a save or an archive came to. */
export type WriteResult =
  | { readonly kind: 'saved'; readonly record: LumenRecord }
  /** Someone else saved first. Nothing was changed; this is the record as it is now. */
  | { readonly kind: 'stale'; readonly current: LumenRecord }
  | { readonly kind: 'refused'; readonly error: string; readonly issues: readonly RecordIssue[] }

function recordsPath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/records`
}

function recordPath(workspaceSlug: string, recordId: string): string {
  return `${recordsPath(workspaceSlug)}/${encodeURIComponent(recordId)}`
}

/** The query string for a list. Field filters go as `field.<name>`. */
export function listQueryString(query: RecordListQuery): string {
  const params = new URLSearchParams({ type: query.type, sort: query.sort })

  if (query.status !== null) {
    params.set('status', query.status)
  }

  if (query.ownerId !== null) {
    params.set('owner', query.ownerId)
  }

  if (query.tagId !== null) {
    params.set('tag', query.tagId)
  }

  for (const [key, value] of Object.entries(query.fields)) {
    params.set(`field.${key}`, value)
  }

  if (query.includeArchived) {
    params.set('archived', 'true')
  }

  if (query.includeHidden) {
    params.set('includeHidden', 'true')
  }

  if (query.cursor !== null) {
    params.set('cursor', query.cursor)
  }

  return params.toString()
}

export async function describeType(name: string, signal: AbortSignal): Promise<ApiResult<DescribedType>> {
  return callApiFor({ method: 'GET', url: `/v1/record-types/${encodeURIComponent(name)}`, signal }, describedSchema)
}

export async function listRecords(workspaceSlug: string, query: RecordListQuery, signal?: AbortSignal): Promise<ApiResult<RecordPage>> {
  return callApiFor(
    { method: 'GET', url: `${recordsPath(workspaceSlug)}?${listQueryString(query)}`, ...(signal === undefined ? {} : { signal }) },
    pageSchema,
  )
}

export async function fetchRecord(workspaceSlug: string, recordId: string, signal: AbortSignal): Promise<ApiResult<ReadRecord>> {
  const result = await callApiFor({ method: 'GET', url: recordPath(workspaceSlug, recordId), signal }, readRecordSchema)

  if (result.kind !== 'ok') {
    return result
  }

  const { externalRefs = [], ...record } = result.value.record

  return { ...result, value: { ...record, holdsExternalRefs: externalRefs.length > 0 } }
}

/** A Person's page, in any workspace the person reaches. Anyone else gets 404. */
export async function fetchPersonPage(recordId: string, signal: AbortSignal): Promise<ApiResult<PersonPage>> {
  return callApiFor({ method: 'GET', url: `/v1/people/${encodeURIComponent(recordId)}`, signal }, personPageSchema)
}

/** The current Persons in this workspace, who may own its records and fill its Person fields (ADR-0031). */
export async function fetchOwnerCandidates(workspaceSlug: string, signal: AbortSignal): Promise<ApiResult<readonly OwnerCandidate[]>> {
  const result = await callApiFor({ method: 'GET', url: `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/owner-candidates`, signal }, candidatesSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.candidates } : result
}

/** A refusal's field issues, when the server sent any. */
function issuesOf(body: unknown): readonly RecordIssue[] {
  const parsed = issuesBodySchema.safeParse(body)

  return parsed.success ? parsed.data.issues : []
}

/** Turns a write's answer into a WriteResult. A 409 `stale` carries the current record. */
function writeResult(result: ApiResult<z.infer<typeof oneSchema>>): WriteResult {
  if (result.kind === 'ok') {
    return { kind: 'saved', record: result.value.record }
  }

  if (result.error === 'stale') {
    const stale = staleBodySchema.safeParse(result.body)

    // A stale answer always carries the record. Without it the screen could not show the newer version.
    if (!stale.success) {
      throw new Error('The server said the record had changed, but did not send the newer version.')
    }

    return { kind: 'stale', current: stale.data.record }
  }

  return { kind: 'refused', error: result.error, issues: issuesOf(result.body) }
}

/** The envelope, body and fields a save sends. The type goes only on create. */
export interface RecordDraft {
  readonly title: string
  readonly status: string
  readonly ownerId: string | null
  /** Left out on create for the type's default: today plus its review interval. Null for none. */
  readonly reviewBy?: string | null
  /** Left out for a type without a classification. */
  readonly classification?: string | null
  readonly body: string
  readonly fields: Readonly<Record<string, unknown>>
  /** Replaces the record's tags. Left out to keep them as they are, or for none on create. */
  readonly tagIds?: readonly string[]
  /** A page's parent in the handbook, on create only. Null for the top. */
  readonly parentId?: string | null
  /** What the change does, for its revision. Left out for none. */
  readonly summary?: string
  /** What the change was based on: URLs, file paths or ticket ids. Left out for none. */
  readonly sources?: readonly string[]
}

export async function createRecord(workspaceSlug: string, type: string, draft: RecordDraft): Promise<WriteResult> {
  return writeResult(await callApiFor({ method: 'POST', url: recordsPath(workspaceSlug), body: { type, ...draft } }, oneSchema))
}

/** Saves `draft` over the record at `revision`. Never overwrites a newer save: that answers `stale`. */
export async function updateRecord(workspaceSlug: string, recordId: string, revision: number, draft: RecordDraft): Promise<WriteResult> {
  return writeResult(
    await callApiFor(
      { method: 'PATCH', url: recordPath(workspaceSlug, recordId), headers: { 'if-match': `"${revision}"` }, body: draft },
      oneSchema,
    ),
  )
}

export async function moveRecord(workspaceSlug: string, recordId: string, revision: number, to: 'archive' | 'restore'): Promise<WriteResult> {
  return writeResult(
    await callApiFor({ method: 'POST', url: `${recordPath(workspaceSlug, recordId)}/${to}`, headers: { 'if-match': `"${revision}"` } }, oneSchema),
  )
}

const typeNamesSchema = z.object({ types: z.array(z.object({ name: z.string().min(1) })).readonly() })

/** The names of every type the registry holds. A declared link to a type not in it has nothing to point at yet. */
export async function fetchRecordTypeNames(signal: AbortSignal): Promise<ApiResult<readonly string[]>> {
  const result = await callApiFor({ method: 'GET', url: '/v1/record-types', signal }, typeNamesSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.types.map((type) => type.name) } : result
}

const linkWorkspaceSchema = z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) })

/**
 * The record at the other end of a link. A restricted one carries its
 * workspace and nothing else (`packages/server/src/routes/links.ts`).
 */
const linkEndSchema = z.discriminatedUnion('restricted', [
  z.object({ restricted: z.literal(true), workspace: linkWorkspaceSchema }),
  z.object({
    restricted: z.literal(false),
    id: z.string().min(1),
    workspace: linkWorkspaceSchema,
    type: z.string().min(1),
    title: z.string(),
    status: z.string(),
    archived: z.boolean(),
  }),
])

const linkSchema = z.object({
  // Null for an owner link, which comes from the record's owner, and for a link from a record the person cannot see. Neither can be removed here.
  id: z.string().min(1).nullable(),
  derived: z.boolean(),
  kind: z.string().min(1),
  label: z.string().min(1),
  direction: z.enum(['outgoing', 'incoming']),
  note: z.string().nullable(),
  far: linkEndSchema,
})

const recordLinksSchema = z.object({ outgoing: z.array(linkSchema).readonly(), incoming: z.array(linkSchema).readonly(), truncated: z.boolean() })
const createdLinkSchema = z.object({ link: linkSchema })

export type LinkEnd = Readonly<z.infer<typeof linkEndSchema>>
export type RecordLink = Readonly<z.infer<typeof linkSchema>>
export type RecordLinks = Readonly<z.infer<typeof recordLinksSchema>>

function linksPath(workspaceSlug: string, recordId: string): string {
  return `${recordPath(workspaceSlug, recordId)}/links`
}

/** Every link touching a record, both ways, with its owner. */
export async function fetchRecordLinks(workspaceSlug: string, recordId: string, signal: AbortSignal): Promise<ApiResult<RecordLinks>> {
  return callApiFor({ method: 'GET', url: linksPath(workspaceSlug, recordId), signal }, recordLinksSchema)
}

export interface LinkDraft {
  readonly targetId: string
  readonly kind: string
  /** Null for none. */
  readonly note: string | null
}

export async function createLink(workspaceSlug: string, recordId: string, draft: LinkDraft): Promise<ApiResult<RecordLink>> {
  const result = await callApiFor({ method: 'POST', url: linksPath(workspaceSlug, recordId), body: draft }, createdLinkSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.link } : result
}

export async function removeLink(workspaceSlug: string, recordId: string, linkId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: `${linksPath(workspaceSlug, recordId)}/${encodeURIComponent(linkId)}` }, null)
}

/**
 * A record's history (`GET .../records/:id/revisions`, ADR-0013): each
 * revision with who made it, where from, why, and a short envelope.
 */
const revisionSummarySchema = z.object({
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  // `name` is the account's name now. Null when there is no account, as for history kept before revisions.
  // `credential` is the API key or MCP client the account acted through, by its name now, or null when none did.
  actor: z.object({
    kind: z.string().min(1),
    accountId: z.string().min(1).nullable(),
    name: z.string().nullable(),
    credential: z.object({ kind: z.enum(['api_key', 'oauth_grant']), name: z.string().nullable(), deleted: z.boolean() }).nullable(),
  }),
  surface: z.string().min(1),
  summary: z.string().nullable(),
  sources: z.array(z.string()).readonly(),
  revertedFrom: z.number().int().positive().nullable(),
  title: z.string(),
  status: z.string(),
  archived: z.boolean(),
  // Set when a platform admin removed this revision's content (VEL-578, ADR-0021).
  redactedAt: z.iso.datetime().nullable(),
})

const revisionPageSchema = z.object({
  revisions: z.array(revisionSummarySchema).readonly(),
  nextCursor: z.string().nullable(),
  // Revisions the person may not see: drafts, for a viewer.
  hiddenCount: z.number().int().nonnegative(),
})

const revisionSchema = revisionSummarySchema.extend({
  slug: z.string(),
  // `name` is a current Person's name, or null when the owner is no longer a current Person the person can read.
  owner: z.object({ id: z.string().min(1), name: z.string().nullable() }).nullable(),
  body: z.string(),
  fields: z.record(z.string(), z.unknown()),
  classification: z.string().nullable(),
  reviewBy: z.string().nullable(),
  // With the names they had at the time.
  tags: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })).readonly(),
  // The external references the record had, by the names they had at the time (ADR-0026).
  externalRefs: z.array(z.object({ provider: z.string().min(1), objectType: z.string().min(1), externalId: z.string().min(1), displayName: z.string().min(1) })).readonly(),
})

const oneRevisionSchema = z.object({ revision: revisionSchema })

export type RevisionSummary = Readonly<z.infer<typeof revisionSummarySchema>>
export type RevisionPage = Readonly<z.infer<typeof revisionPageSchema>>
export type Revision = Readonly<z.infer<typeof revisionSchema>>

/** A page of the record's revisions, newest first. `limit` is 1 to 100; the server's default is 50. */
export async function fetchRevisions(
  workspaceSlug: string,
  recordId: string,
  query: { readonly cursor: string | null; readonly limit?: number },
  signal?: AbortSignal,
): Promise<ApiResult<RevisionPage>> {
  const params = new URLSearchParams()

  if (query.cursor !== null) {
    params.set('cursor', query.cursor)
  }

  if (query.limit !== undefined) {
    params.set('limit', String(query.limit))
  }

  const search = params.toString()

  return callApiFor(
    { method: 'GET', url: `${recordPath(workspaceSlug, recordId)}/revisions${search === '' ? '' : `?${search}`}`, ...(signal === undefined ? {} : { signal }) },
    revisionPageSchema,
  )
}

/**
 * The links made and removed from or to a record
 * (`GET .../records/:id/link-changes`, ADR-0018). The far end reads as in
 * the Links panel, or as deleted when it no longer exists. `provenance` is
 * null for a change made from a record the person cannot see.
 */
const linkChangeFarSchema = z.union([z.object({ deleted: z.literal(true) }).strict(), linkEndSchema])

const linkChangeSchema = z.object({
  // Null, with `provenance`, for a change made from a record the person cannot see.
  id: z.string().min(1).nullable(),
  action: z.enum(['created', 'deleted']),
  kind: z.string().min(1),
  label: z.string().min(1),
  direction: z.enum(['outgoing', 'incoming']),
  createdAt: z.iso.datetime(),
  far: linkChangeFarSchema,
  provenance: z
    .object({
      actor: revisionSummarySchema.shape.actor,
      surface: z.string().min(1),
      summary: z.string().nullable(),
      sources: z.array(z.string()).readonly(),
    })
    .nullable(),
})

const linkChangePageSchema = z.object({ changes: z.array(linkChangeSchema).readonly(), nextCursor: z.string().nullable() })

export type LinkChangeFar = Readonly<z.infer<typeof linkChangeFarSchema>>
export type LinkChange = Readonly<z.infer<typeof linkChangeSchema>>
export type LinkChangePage = Readonly<z.infer<typeof linkChangePageSchema>>

/** A page of the record's link changes, newest first. The server's default page is 50. */
export async function fetchLinkChanges(workspaceSlug: string, recordId: string, query: { readonly cursor: string | null }, signal?: AbortSignal): Promise<ApiResult<LinkChangePage>> {
  const search = query.cursor === null ? '' : `?${new URLSearchParams({ cursor: query.cursor }).toString()}`

  return callApiFor({ method: 'GET', url: `${recordPath(workspaceSlug, recordId)}/link-changes${search}`, ...(signal === undefined ? {} : { signal }) }, linkChangePageSchema)
}

/** One revision in full. */
export async function fetchRevision(workspaceSlug: string, recordId: string, revision: number, signal?: AbortSignal): Promise<ApiResult<Revision>> {
  const result = await callApiFor(
    { method: 'GET', url: `${recordPath(workspaceSlug, recordId)}/revisions/${revision}`, ...(signal === undefined ? {} : { signal }) },
    oneRevisionSchema,
  )

  return result.kind === 'ok' ? { ...result, value: result.value.revision } : result
}

/** Restores revision `toRevision` as a new revision, based on the record at `revision`. Never overwrites a newer save: that answers `stale`. */
export async function revertRecord(workspaceSlug: string, recordId: string, revision: number, toRevision: number): Promise<WriteResult> {
  return writeResult(
    await callApiFor(
      { method: 'POST', url: `${recordPath(workspaceSlug, recordId)}/revert`, headers: { 'if-match': `"${revision}"` }, body: { toRevision } },
      oneSchema,
    ),
  )
}

/**
 * A record's external references (`.../records/:id/external-refs`,
 * ADR-0026): pointers to items in outside systems, such as a Kelpie company,
 * with a stored snapshot of each. Adding and removing change the record and
 * name its revision. A refresh asks the outside system again.
 */
const externalRefSchema = z.object({
  id: z.string().min(1),
  provider: z.string().min(1),
  providerDisplayName: z.string().min(1),
  objectType: z.string().min(1),
  label: z.string().min(1),
  externalId: z.string().min(1),
  displayName: z.string().min(1),
  summary: z.string().nullable(),
  // The item's stage or status, such as a Kelpie pipeline stage (VEL-560). Null when it has none.
  status: z.string().nullable(),
  url: z.string().min(1),
  // When the outside system first said the item no longer exists.
  goneAt: z.iso.datetime().nullable(),
  refreshedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
})

const externalRefsSchema = z.object({ refs: z.array(externalRefSchema).readonly(), declared: recordTypeSchema.shape.externalRefs })
const externalRefChangeSchema = z.object({ ref: externalRefSchema, revision: z.number().int().positive() })
const externalRefRefreshSchema = z.object({ ref: externalRefSchema, result: z.enum(['refreshed', 'gone']) })
const externalRefStaleSchema = z.object({ error: z.literal('stale_revision'), record: recordSchema })
const externalUnavailableSchema = z.object({ error: z.literal('external_unavailable'), message: z.string().min(1) })

export type ExternalRef = Readonly<z.infer<typeof externalRefSchema>>
export type RecordExternalRefs = Readonly<z.infer<typeof externalRefsSchema>>

/** What an add, a removal or a refresh came to. */
export type ExternalRefResult =
  | { readonly kind: 'changed' }
  /** A refresh found the item no longer in the outside system. The reference is kept, and marked gone. */
  | { readonly kind: 'gone' }
  /** Someone else saved the record first. Nothing was changed; this is the record as it is now. */
  | { readonly kind: 'stale'; readonly current: LumenRecord }
  /** `detail` is the outside system's own explanation, when it could not answer. */
  | { readonly kind: 'refused'; readonly error: string; readonly detail: string | null }

function externalRefsPath(workspaceSlug: string, recordId: string): string {
  return `${recordPath(workspaceSlug, recordId)}/external-refs`
}

function externalRefResult(result: ApiResult<unknown>): ExternalRefResult {
  if (result.kind === 'ok') {
    return { kind: 'changed' }
  }

  if (result.error === 'stale_revision') {
    const stale = externalRefStaleSchema.safeParse(result.body)

    // A stale answer always carries the record. Without it the screen could not show the newer version.
    if (!stale.success) {
      throw new Error('The server said the record had changed, but did not send the newer version.')
    }

    return { kind: 'stale', current: stale.data.record }
  }

  const unavailable = externalUnavailableSchema.safeParse(result.body)

  return { kind: 'refused', error: result.error, detail: unavailable.success ? unavailable.data.message : null }
}

export async function fetchExternalRefs(workspaceSlug: string, recordId: string, signal: AbortSignal): Promise<ApiResult<RecordExternalRefs>> {
  return callApiFor({ method: 'GET', url: externalRefsPath(workspaceSlug, recordId), signal }, externalRefsSchema)
}

export interface ExternalRefDraft {
  readonly provider: string
  /** Left out when the address says it, or the type takes one kind from the provider. */
  readonly objectType?: string
  /** The item's id, or its address in the outside system. */
  readonly address: string
}

/** Adds a reference to the record at `revision`. Never over a newer save: that answers `stale`. */
export async function addExternalRef(workspaceSlug: string, recordId: string, revision: number, draft: ExternalRefDraft): Promise<ExternalRefResult> {
  return externalRefResult(
    await callApiFor({ method: 'POST', url: externalRefsPath(workspaceSlug, recordId), headers: { 'if-match': `"${revision}"` }, body: draft }, externalRefChangeSchema),
  )
}

export async function removeExternalRef(workspaceSlug: string, recordId: string, revision: number, refId: string): Promise<ExternalRefResult> {
  return externalRefResult(
    await callApiFor(
      { method: 'DELETE', url: `${externalRefsPath(workspaceSlug, recordId)}/${encodeURIComponent(refId)}`, headers: { 'if-match': `"${revision}"` } },
      externalRefChangeSchema,
    ),
  )
}

/** Asks the outside system for the item again. Changes no revision. */
export async function refreshExternalRef(workspaceSlug: string, recordId: string, refId: string): Promise<ExternalRefResult> {
  const answer = await callApiFor({ method: 'POST', url: `${externalRefsPath(workspaceSlug, recordId)}/${encodeURIComponent(refId)}/refresh` }, externalRefRefreshSchema)

  return answer.kind === 'ok' && answer.value.result === 'gone' ? { kind: 'gone' } : externalRefResult(answer)
}

/**
 * Items an outside system holds, found by name for the picker
 * (`.../external-refs/search`, VEL-558). Nothing is stored; picking one adds
 * it with `addExternalRef`.
 */
const externalSearchSchema = z.object({
  items: z
    .array(
      z.object({
        externalId: z.string().min(1),
        displayName: z.string().min(1),
        description: z.string().nullable(),
        detail: z.string().nullable(),
        alreadyLinked: z.boolean(),
      }),
    )
    .readonly(),
  // Where a missing item can be created in the outside system.
  createUrl: z.string().nullable(),
})

export type ExternalSearchResults = Readonly<z.infer<typeof externalSearchSchema>>
export type ExternalSearchItem = ExternalSearchResults['items'][number]

/** What a search came to. `detail` is the outside system's own explanation, when it could not answer. */
export type ExternalSearchAnswer =
  | { readonly kind: 'ok'; readonly value: ExternalSearchResults }
  | { readonly kind: 'refused'; readonly error: string; readonly detail: string | null }

export interface ExternalSearchRequest {
  readonly provider: string
  readonly objectType: string
  readonly query: string
}

/** Searches a provider for items the record may point at. */
export async function searchExternalRefs(workspaceSlug: string, recordId: string, request: ExternalSearchRequest, signal: AbortSignal): Promise<ExternalSearchAnswer> {
  const query = new URLSearchParams({ provider: request.provider, objectType: request.objectType, q: request.query })
  const answer = await callApiFor({ method: 'GET', url: `${externalRefsPath(workspaceSlug, recordId)}/search?${query.toString()}`, signal }, externalSearchSchema)

  if (answer.kind === 'ok') {
    return { kind: 'ok', value: answer.value }
  }

  const unavailable = externalUnavailableSchema.safeParse(answer.body)

  return { kind: 'refused', error: answer.error, detail: unavailable.success ? unavailable.data.message : null }
}

/**
 * The people at a reference's item, read live from the outside system
 * (`.../external-refs/:refId/contacts`, VEL-559). Nothing is stored, and the
 * answer is never a record.
 */
const externalContactsSchema = z.object({
  contacts: z
    .array(
      z.object({
        externalId: z.string().min(1),
        name: z.string().min(1),
        email: z.string().nullable(),
        titles: z.array(z.string()).readonly(),
        url: z.string().min(1),
      }),
    )
    .readonly(),
  truncated: z.boolean(),
})

export type ExternalContacts = Readonly<z.infer<typeof externalContactsSchema>>
export type ExternalContact = ExternalContacts['contacts'][number]

/** What a contacts read came to. `detail` is the outside system's own explanation, when it could not answer. */
export type ExternalContactsAnswer =
  | { readonly kind: 'ok'; readonly value: ExternalContacts }
  | { readonly kind: 'refused'; readonly error: string; readonly detail: string | null }

/** Lists the people at a reference's item. Reads only. */
export async function fetchExternalContacts(workspaceSlug: string, recordId: string, refId: string, signal: AbortSignal): Promise<ExternalContactsAnswer> {
  const answer = await callApiFor({ method: 'GET', url: `${externalRefsPath(workspaceSlug, recordId)}/${encodeURIComponent(refId)}/contacts`, signal }, externalContactsSchema)

  if (answer.kind === 'ok') {
    return { kind: 'ok', value: answer.value }
  }

  const unavailable = externalUnavailableSchema.safeParse(answer.body)

  return { kind: 'refused', error: answer.error, detail: unavailable.success ? unavailable.data.message : null }
}

/** True for a link the UI may open: http or https only. Pure. */
export function isOpenableUrl(url: string): boolean {
  return URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol)
}
