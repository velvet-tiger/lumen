import type { WorkspaceScope } from '../db/workspaceScope.ts'
import type { SnippetSegment } from './snippet.ts'

/**
 * What search asks of an index (ADR-0022). The search service
 * (`services/search.ts`) checks the caller's input and reach, then asks an
 * index for one page. Full-text search in Postgres is the one index today
 * (`postgresSearchIndex.ts`). Semantic search (VEL-572) can replace it behind
 * this interface without changing the service, the routes or the tool.
 *
 * An index reads only what the scope reaches: every query takes its
 * workspace condition from `withinScope`, which also keeps a viewer from a
 * draft page (ADR-0011). An index changes nothing.
 */

/** Filters the service has checked. A workspace id is one the scope reaches. */
export interface SearchFilters {
  /** One workspace, or every workspace the scope reaches when null. */
  readonly workspaceId: string | null
  readonly type: string | null
  readonly status: string | null
  readonly ownerId: string | null
  /** A tag of `workspaceId`. Only with a workspace. */
  readonly tagId: string | null
  readonly includeArchived: boolean
}

export interface SearchQuery extends SearchFilters {
  /** What the person typed, trimmed. Never spliced into SQL. */
  readonly text: string
  /** How many matches to skip. */
  readonly offset: number
  /** How many matches to give back at most. */
  readonly limit: number
}

export interface SuggestQuery extends SearchFilters {
  readonly text: string
  readonly limit: number
}

/** One match, without the names the service adds: workspace, owner and tags. */
export interface SearchHit {
  readonly id: string
  readonly workspaceId: string
  readonly type: string
  readonly title: string
  readonly status: string
  readonly ownerId: string | null
  readonly archivedAt: Date | null
  readonly updatedAt: Date
}

/** A match with a passage of its body, matched words marked. */
export interface SearchHitWithSnippet extends SearchHit {
  readonly snippet: readonly SnippetSegment[]
}

export interface SearchIndex {
  /** The best matches first, then the newest, then by id. An empty or stopword-only query matches nothing. */
  readonly search: (scope: WorkspaceScope, query: SearchQuery) => Promise<readonly SearchHitWithSnippet[]>
  /** Titles that hold every word typed, the last one as a prefix: for typeahead. */
  readonly suggest: (scope: WorkspaceScope, query: SuggestQuery) => Promise<readonly SearchHit[]>
}
