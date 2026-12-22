import { z } from 'zod'

import { callApiFor } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'

/**
 * The search routes the UI uses (`packages/server/src/routes/search.ts`, VEL-538):
 * the same ones an agent uses. A snippet comes as segments of plain text,
 * never HTML, so the screen marks each match itself.
 */

/** The longest search text the service takes. */
export const SEARCH_TEXT_MAX_CHARACTERS = 200

const workspaceSchema = z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) })

const suggestionSchema = z.object({
  id: z.string().min(1),
  workspace: workspaceSchema,
  type: z.string().min(1),
  title: z.string(),
  status: z.string().min(1),
  archived: z.boolean(),
})

const resultSchema = suggestionSchema.extend({
  // A null name is a Person the caller cannot read.
  owner: z.object({ id: z.string().min(1), name: z.string().min(1).nullable() }).nullable(),
  tags: z.array(z.string()).readonly(),
  updatedAt: z.string().min(1),
  snippet: z.array(z.object({ text: z.string(), match: z.boolean() })).readonly(),
})

const pageSchema = z.object({ results: z.array(resultSchema).readonly(), nextCursor: z.string().min(1).nullable() })

const suggestionsSchema = z.object({ suggestions: z.array(suggestionSchema).readonly() })

export type SearchSuggestion = Readonly<z.infer<typeof suggestionSchema>>
export type SearchResult = Readonly<z.infer<typeof resultSchema>>
export type SearchResultPage = Readonly<z.infer<typeof pageSchema>>

/** What the results page asks for. Null means no filter. */
export interface SearchQuery {
  readonly q: string
  /** A workspace slug. Null searches every workspace the person reaches. */
  readonly workspace: string | null
  readonly type: string | null
  readonly status: string | null
  /** A tag's name. Needs `workspace`: each workspace has its own tags. */
  readonly tag: string | null
  readonly includeArchived: boolean
}

/** The query string for a search, as the route reads it. */
export function searchQueryString(query: SearchQuery, cursor: string | null): string {
  const params = new URLSearchParams({ q: query.q })
  const optional: readonly (readonly [string, string | null])[] = [
    ['workspace', query.workspace],
    ['type', query.type],
    ['status', query.status],
    ['tag', query.tag],
    ['includeArchived', query.includeArchived ? 'true' : null],
    ['cursor', cursor],
  ]

  for (const [name, value] of optional) {
    if (value !== null) {
      params.set(name, value)
    }
  }

  return params.toString()
}

export async function searchRecords(query: SearchQuery, cursor: string | null, signal?: AbortSignal): Promise<ApiResult<SearchResultPage>> {
  return callApiFor({ method: 'GET', url: `/v1/search?${searchQueryString(query, cursor)}`, ...(signal === undefined ? {} : { signal }) }, pageSchema)
}

/** Titles that start with what was typed, in every workspace the person reaches. With `type`, only records of that type. */
export async function suggestRecords(text: string, signal: AbortSignal, type: string | null = null): Promise<ApiResult<readonly SearchSuggestion[]>> {
  const params = new URLSearchParams({ q: text })

  if (type !== null) {
    params.set('type', type)
  }

  const result = await callApiFor({ method: 'GET', url: `/v1/search/suggest?${params.toString()}`, signal }, suggestionsSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.suggestions } : result
}
