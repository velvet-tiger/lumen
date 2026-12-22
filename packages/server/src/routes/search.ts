import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import type { RecordIssue } from '../records/recordRules.ts'
import { SEARCH_CURSOR_MAX_CHARACTERS } from '../services/search.ts'
import type { SearchInput, SearchRefusal, SearchResultView, SearchService, SuggestInput, SuggestionView } from '../services/search.ts'
import type { Caller } from '../actor.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { invalidRequest, noStore, requireSameOriginForCookies } from './requestRules.ts'

/**
 * Search routes (VEL-538): thin adapters over `services/search.ts`.
 *
 *   GET /v1/search?q=&workspace=&type=&status=&owner=&tag=&includeArchived=&cursor=&limit=
 *       a page of matches, the best first; `workspace` is a slug, and with none
 *       every workspace the caller reaches is searched; `tag` is a tag's name
 *       and needs `workspace`
 *   GET /v1/search/suggest?q=&workspace=&type=
 *       at most 8 titles that start with what was typed, for typeahead;
 *       `type` keeps one record type, as the Links panel's picker needs (VEL-600)
 *
 * A session and an API key reach them, as they reach the record routes, under
 * the same rate limits. An OAuth access token works on `/mcp` only, so it gets
 * 401 here (decision 92). A workspace the caller cannot reach answers 404,
 * the same as one that does not exist. Answers are never cached.
 */

export const SEARCH_PATH = '/v1/search'
export const SUGGEST_PATH = `${SEARCH_PATH}/suggest`

export interface SearchRouteDependencies extends SessionCheckDependencies {
  readonly search: SearchService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const SEARCH_REFUSAL_STATUSES = {
  not_found: 404,
  invalid_input: 400,
  invalid_status: 422,
  invalid_cursor: 400,
  tag_invalid: 422,
} as const satisfies Record<SearchRefusal, number>

/** Codes the search routes answer with besides the service's refusals. Exported for the UI messages test. */
export const SEARCH_ROUTE_ERRORS = ['invalid_request'] as const

/** Each value is checked again by the service. These only bound what is read. */
const searchQuerySchema = z
  .object({
    q: z.string().max(1_000),
    workspace: z.string().max(100).optional(),
    type: z.string().max(100).optional(),
    status: z.string().max(100).optional(),
    owner: z.string().max(200).optional(),
    tag: z.string().max(500).optional(),
    includeArchived: z.enum(['true', 'false']).optional(),
    cursor: z.string().min(1).max(SEARCH_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.string().regex(/^[0-9]{1,3}$/u).transform(Number).optional(),
  })
  .strict()

const suggestQuerySchema = z.object({ q: z.string().max(1_000), workspace: z.string().max(100).optional(), type: z.string().max(100).optional() }).strict()

/**
 * The query string as an object, or null when a parameter is given twice.
 * Reads the raw pairs into a Map, so a name such as `__proto__` stays an own
 * key the strict schema refuses.
 */
function queryParameters(c: Context): Readonly<Record<string, string>> | null {
  const parameters = new Map<string, string>()

  for (const [name, value] of new URL(c.req.url).searchParams) {
    if (parameters.has(name)) {
      return null
    }

    parameters.set(name, value)
  }

  return Object.fromEntries(parameters)
}

/** The search input from the query string, or null when it is malformed. Pure. */
export function searchInputFromQuery(parameters: Readonly<Record<string, string>>): SearchInput | null {
  const parsed = searchQuerySchema.safeParse(parameters)

  if (!parsed.success) {
    return null
  }

  const query = parsed.data

  return {
    q: query.q,
    ...(query.workspace === undefined ? {} : { workspace: query.workspace }),
    ...(query.type === undefined ? {} : { type: query.type }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.owner === undefined ? {} : { ownerId: query.owner }),
    ...(query.tag === undefined ? {} : { tag: query.tag }),
    ...(query.includeArchived === undefined ? {} : { includeArchived: query.includeArchived === 'true' }),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    ...(query.limit === undefined ? {} : { limit: query.limit }),
  }
}

function suggestInputFromQuery(parameters: Readonly<Record<string, string>>): SuggestInput | null {
  const parsed = suggestQuerySchema.safeParse(parameters)

  if (!parsed.success) {
    return null
  }

  const query = parsed.data

  return {
    q: query.q,
    ...(query.workspace === undefined ? {} : { workspace: query.workspace }),
    ...(query.type === undefined ? {} : { type: query.type }),
  }
}

function refusal(c: Context, reason: SearchRefusal, issues: readonly RecordIssue[]): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, SEARCH_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): Caller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** A suggestion as JSON. */
export function suggestionJson(view: SuggestionView) {
  return { id: view.id, workspace: view.workspace, type: view.type, title: view.title, status: view.status, archived: view.archived }
}

/** A match as JSON: the time as ISO 8601, the snippet as segments of plain text. */
export function searchResultJson(view: SearchResultView) {
  return {
    ...suggestionJson(view),
    owner: view.owner,
    tags: view.tags,
    updatedAt: view.updatedAt.toISOString(),
    snippet: view.snippet.map((segment) => ({ text: segment.text, match: segment.match })),
  }
}

export function searchRoutes(dependencies: SearchRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { search } = dependencies

  // `/*` also matches the bare path in Hono.
  routes.use(`${SEARCH_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(SEARCH_PATH, async (c) => {
    const parameters = queryParameters(c)
    const input = parameters === null ? null : searchInputFromQuery(parameters)

    if (input === null) {
      return invalidRequest(c)
    }

    const outcome = await search.search(caller(c), input)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    return c.json({ results: outcome.value.results.map(searchResultJson), nextCursor: outcome.value.nextCursor }, 200)
  })

  routes.get(SUGGEST_PATH, async (c) => {
    const parameters = queryParameters(c)
    const input = parameters === null ? null : suggestInputFromQuery(parameters)

    if (input === null) {
      return invalidRequest(c)
    }

    const outcome = await search.suggest(caller(c), input)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ suggestions: outcome.value.map(suggestionJson) }, 200)
  })

  return routes
}
