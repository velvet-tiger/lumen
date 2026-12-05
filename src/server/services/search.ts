import { createHash } from 'node:crypto'

import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { Database } from '../db/connection.ts'
import { TAG_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import { findTagByName, listTagsOnRecords } from '../db/tagReads.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { findTextProblem, isStorableId, visibleNameSchema } from '../records/textRules.ts'
import type { SearchFilters, SearchHit, SearchIndex } from '../search/searchIndex.ts'
import type { SnippetSegment } from '../search/snippet.ts'
import type { RecordService } from './records.ts'

/**
 * Search (VEL-538, ADR-0022): full-text search over every record the caller
 * can read, and title suggestions for typeahead. Knows nothing about HTTP:
 * the REST routes, the MCP `search` tool and the UI share it.
 *
 * With no workspace named, search covers every workspace the caller reaches.
 * A workspace they cannot reach answers `not_found`, the same as one that
 * does not exist. The index reads through the caller's scope, so a record
 * outside it never shows, and a viewer never sees a draft page (ADR-0011).
 * Hidden statuses, such as an ended vendor, are included and show their
 * status: a person searching for a name wants to find it.
 *
 * The index is a dependency (`search/searchIndex.ts`), so semantic search
 * (VEL-572) can replace full-text search without changing this service.
 */

export type SearchRefusal =
  /** A workspace the caller cannot reach, or that does not exist. */
  | 'not_found'
  /** The input has the wrong shape, an unknown type, or a tag without a workspace. `issues` says where. */
  | 'invalid_input'
  /** The status is not one of the type's. */
  | 'invalid_status'
  /** The cursor did not come from this query with these filters. */
  | 'invalid_cursor'
  /** The workspace has no tag with that name. */
  | 'tag_invalid'

export type SearchOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: SearchRefusal; readonly issues: readonly RecordIssue[] }

/** The filters both search and suggestions take. */
export interface SearchFilterInput {
  /** What to look for. Trimmed, then 1 to SEARCH_TEXT_MAX_CHARACTERS characters. */
  readonly q: string
  /** A workspace's slug. Left out: every workspace the caller reaches. */
  readonly workspace?: string
  /** A record type from the registry. */
  readonly type?: string
  /** A status. With `type`, it must be one of the type's. */
  readonly status?: string
  /** Only records this Person owns. */
  readonly ownerId?: string
  /** A tag's name, ignoring case, archived tags included. Needs `workspace`: tags belong to one workspace. */
  readonly tag?: string
  /** True to include archived records. */
  readonly includeArchived?: boolean
}

export interface SearchInput extends SearchFilterInput {
  /** 1 to SEARCH_PAGE_LIMIT_MAX. Left out: SEARCH_PAGE_LIMIT_DEFAULT. */
  readonly limit?: number
  /** A previous page's `nextCursor`, from the same query and filters. */
  readonly cursor?: string
}

export type SuggestInput = SearchFilterInput

export interface SearchWorkspaceView {
  readonly id: string
  readonly slug: string
  readonly name: string
}

/** A match, with only what a results list shows. */
export interface SuggestionView {
  readonly id: string
  readonly workspace: SearchWorkspaceView
  readonly type: string
  readonly title: string
  readonly status: string
  readonly archived: boolean
}

export interface SearchResultView extends SuggestionView {
  /** The owner's id and, when the caller may see it, their name (decision 31). */
  readonly owner: { readonly id: string; readonly name: string | null } | null
  /** Tag names, by name ignoring case. */
  readonly tags: readonly string[]
  readonly updatedAt: Date
  /** A passage of the body, with the matched words marked. Empty when the body is. */
  readonly snippet: readonly SnippetSegment[]
}

export interface SearchPage {
  readonly results: readonly SearchResultView[]
  readonly nextCursor: string | null
}

export interface SearchServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly index: SearchIndex
  /** Names owners as the record screens do, so the Person-name rule stays in one place. */
  readonly records: Pick<RecordService, 'ownerNames'>
}

export interface SearchService {
  /** One page of matches, the best first. */
  readonly search: (caller: Caller, input: SearchInput) => Promise<SearchOutcome<SearchPage>>
  /** At most SUGGESTIONS_MAX titles that start with what was typed, for typeahead. */
  readonly suggest: (caller: Caller, input: SuggestInput) => Promise<SearchOutcome<readonly SuggestionView[]>>
}

export const SEARCH_TEXT_MAX_CHARACTERS = 200
export const SEARCH_PAGE_LIMIT_DEFAULT = 20
export const SEARCH_PAGE_LIMIT_MAX = 50
export const SUGGESTIONS_MAX = 8

/** The furthest a cursor may page. Far past anyone reading results. */
const SEARCH_OFFSET_MAX = 10_000

/** A cursor holds an offset and a short hash: well under this. */
export const SEARCH_CURSOR_MAX_CHARACTERS = 200

const idSchema = z.string().min(1).max(200).refine(isStorableId, { message: 'Not an id' })

const filterShape = {
  q: z.string().trim().min(1, { message: 'Enter something to search for' }).max(SEARCH_TEXT_MAX_CHARACTERS),
  workspace: z.string().min(1).max(100).optional(),
  type: z.string().min(1).max(100).optional(),
  status: z.string().min(1).max(100).optional(),
  ownerId: idSchema.optional(),
  tag: visibleNameSchema(TAG_NAME_MAX_CHARACTERS).optional(),
  includeArchived: z.boolean().optional(),
}

const suggestInputSchema = z.object(filterShape).strict()

const searchInputSchema = z
  .object({
    ...filterShape,
    limit: z.number().int().min(1).max(SEARCH_PAGE_LIMIT_MAX).optional(),
    cursor: z.string().min(1).max(SEARCH_CURSOR_MAX_CHARACTERS).optional(),
  })
  .strict()

type ParsedFilters = z.infer<typeof suggestInputSchema>

function refused(refusal: SearchRefusal, issues: readonly RecordIssue[] = []): { readonly kind: 'refused'; readonly refusal: SearchRefusal; readonly issues: readonly RecordIssue[] } {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** Parses an input at the service boundary. A bad cursor is `invalid_cursor`; anything else `invalid_input`. */
function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): SearchOutcome<Output> {
  // Postgres refuses NUL in text, so it is refused here rather than failing the query.
  const problem = findTextProblem(input)

  if (problem !== null) {
    return refused('invalid_input', [problem])
  }

  const parsed = schema.safeParse(input)

  if (parsed.success) {
    return ok(parsed.data)
  }

  const cursorAtFault = parsed.error.issues[0]?.path[0] === 'cursor'

  return refused(cursorAtFault ? 'invalid_cursor' : 'invalid_input', toRecordIssues(parsed.error, null))
}

/** The filters' type and status, checked against the registry, and a tag only with a workspace. Pure. */
function filterRefusal(registry: RecordTypeRegistry, filters: ParsedFilters): SearchOutcome<null> {
  const definition = filters.type === undefined ? null : registry.find(filters.type)

  if (filters.type !== undefined && definition === null) {
    return refused('invalid_input', [{ path: 'type', message: `"${filters.type}" is not a record type` }])
  }

  if (definition !== null && filters.status !== undefined && !definition.statuses.includes(filters.status)) {
    return refused('invalid_status', [{ path: 'status', message: `"${filters.status}" is not a status of ${definition.name}` }])
  }

  if (filters.tag !== undefined && filters.workspace === undefined) {
    return refused('invalid_input', [{ path: 'tag', message: 'Name a workspace to filter by tag: each workspace has its own tags' }])
  }

  return ok(null)
}

/**
 * A fingerprint of the query and its filters, so a cursor from another
 * search is refused rather than starting this one at a random place. Pure.
 */
function queryFingerprint(filters: ParsedFilters): string {
  const key = [filters.q, filters.workspace, filters.type, filters.status, filters.ownerId, filters.tag?.toLowerCase(), filters.includeArchived === true]

  return createHash('sha256').update(JSON.stringify(key)).digest('base64url').slice(0, 22)
}

const cursorSchema = z.object({ o: z.number().int().min(1).max(SEARCH_OFFSET_MAX), h: z.string().length(22) }).strict()

/** An opaque cursor: where the next page starts, bound to the query. Pure. */
function encodeSearchCursor(offset: number, fingerprint: string): string {
  return Buffer.from(JSON.stringify({ o: offset, h: fingerprint })).toString('base64url')
}

/** The offset a cursor names, or null when it is not this query's. Pure. */
function decodeSearchCursor(cursor: string, fingerprint: string): number | null {
  let decoded: unknown

  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch (error: unknown) {
    // Only text that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }

  const parsed = cursorSchema.safeParse(decoded)

  return parsed.success && parsed.data.h === fingerprint ? parsed.data.o : null
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly filters: SearchFilters
}

/** The caller's scope and the filters as the index takes them, or why they cannot be used. Reads, changes nothing. */
async function reachFilters(dependencies: SearchServiceDependencies, caller: Caller, filters: ParsedFilters): Promise<SearchOutcome<Reached>> {
  const checked = filterRefusal(dependencies.registry, filters)

  if (checked.kind === 'refused') {
    return checked
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const workspace = filters.workspace === undefined ? null : findReachableWorkspace(scope, filters.workspace)

  if (filters.workspace !== undefined && workspace === null) {
    return refused('not_found')
  }

  const tagId = await tagIdOf(dependencies.db, scope, workspace, filters.tag)

  if (tagId.kind === 'refused') {
    return tagId
  }

  return ok({
    scope,
    filters: {
      workspaceId: workspace?.id ?? null,
      type: filters.type ?? null,
      status: filters.status ?? null,
      ownerId: filters.ownerId ?? null,
      tagId: tagId.value,
      includeArchived: filters.includeArchived ?? false,
    },
  })
}

/** The id of the workspace's tag with this name, as the records list resolves it, or null for no tag filter. */
async function tagIdOf(db: Database, scope: WorkspaceScope, workspace: ScopedWorkspace | null, name: string | undefined): Promise<SearchOutcome<string | null>> {
  if (name === undefined || workspace === null) {
    return ok(null)
  }

  const found = await findTagByName(db, scope, workspace.id, name)

  return found === null ? refused('tag_invalid', [{ path: 'tag', message: `No tag named "${name}" in this workspace` }]) : ok(found.id)
}

function workspaceOf(scope: WorkspaceScope, hit: SearchHit): SearchWorkspaceView {
  const workspace = scope.workspaces.find((candidate) => candidate.id === hit.workspaceId)

  // The index reads through the scope, so a hit outside it is a bug: never show it.
  if (workspace === undefined) {
    throw new Error(`search: record ${hit.id} is in a workspace outside the caller's scope`)
  }

  return { id: workspace.id, slug: workspace.slug, name: workspace.name }
}

function suggestionOf(scope: WorkspaceScope, hit: SearchHit): SuggestionView {
  return { id: hit.id, workspace: workspaceOf(scope, hit), type: hit.type, title: hit.title, status: hit.status, archived: hit.archivedAt !== null }
}

/** Tag names on each record, by name, through the scope. */
async function tagNamesOf(db: Database, scope: WorkspaceScope, ids: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
  const byRecord = new Map<string, string[]>()

  for (const row of await listTagsOnRecords(db, scope, ids)) {
    byRecord.set(row.recordId, [...(byRecord.get(row.recordId) ?? []), row.name])
  }

  return byRecord
}

async function search(dependencies: SearchServiceDependencies, caller: Caller, input: SearchInput): Promise<SearchOutcome<SearchPage>> {
  const parsed = parseInput(searchInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const { cursor, limit: asked, ...filterValues } = parsed.value
  const fingerprint = queryFingerprint(filterValues)
  const offset = cursor === undefined ? 0 : decodeSearchCursor(cursor, fingerprint)

  if (offset === null) {
    return refused('invalid_cursor')
  }

  const reached = await reachFilters(dependencies, caller, filterValues)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, filters } = reached.value
  const limit = asked ?? SEARCH_PAGE_LIMIT_DEFAULT
  // One more than asked for says whether there is a next page.
  const hits = await dependencies.index.search(scope, { ...filters, text: filterValues.q, offset, limit: limit + 1 })
  const page = hits.slice(0, limit)
  const tags = await tagNamesOf(
    dependencies.db,
    scope,
    page.map((hit) => hit.id),
  )
  const owners = await dependencies.records.ownerNames(
    caller,
    page.flatMap((hit) => (hit.ownerId === null ? [] : [hit.ownerId])),
  )
  const next = offset + limit

  return ok({
    results: page.map((hit) => ({
      ...suggestionOf(scope, hit),
      owner: hit.ownerId === null ? null : { id: hit.ownerId, name: owners.get(hit.ownerId) ?? null },
      tags: tags.get(hit.id) ?? [],
      updatedAt: hit.updatedAt,
      snippet: hit.snippet,
    })),
    nextCursor: hits.length > limit && next <= SEARCH_OFFSET_MAX ? encodeSearchCursor(next, fingerprint) : null,
  })
}

async function suggest(dependencies: SearchServiceDependencies, caller: Caller, input: SuggestInput): Promise<SearchOutcome<readonly SuggestionView[]>> {
  const parsed = parseInput(suggestInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachFilters(dependencies, caller, parsed.value)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, filters } = reached.value
  const hits = await dependencies.index.suggest(scope, { ...filters, text: parsed.value.q, limit: SUGGESTIONS_MAX })

  return ok(hits.map((hit) => suggestionOf(scope, hit)))
}

export function createSearchService(dependencies: SearchServiceDependencies): SearchService {
  return {
    search: (caller, input) => search(dependencies, caller, input),
    suggest: (caller, input) => suggest(dependencies, caller, input),
  }
}
