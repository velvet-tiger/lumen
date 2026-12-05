import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { DatabaseExecutor } from '../db/connection.ts'
import { RECORD_SEARCH_BODY_CHARACTERS, record, recordTag } from '../db/schema/index.ts'
import { withinScope } from '../db/workspaceScope.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import { prefixQuery } from './prefixQuery.ts'
import type { SearchFilters, SearchHit, SearchHitPage, SearchIndex, SearchQuery, SuggestQuery } from './searchIndex.ts'
import { SNIPPET_START, SNIPPET_STOP, snippetSegments } from './snippet.ts'

/**
 * Full-text search in Postgres (VEL-538, ADR-0022), over the generated
 * `record.search_vector` (migration 0030): title at weight A, string fields
 * at B, the start of the body at C, with the english configuration.
 *
 * Search reads the text with `websearch_to_tsquery`, which takes what people
 * type (quoted phrases, `or`, a leading `-`) and never fails on syntax.
 * Suggestions build a `to_tsquery` from letters and digits only
 * (`prefixQuery.ts`). The text is always a parameter. A query with no
 * word to look for matches nothing: one with no lexemes left, such as only
 * stopwords, and one whose terms can all be satisfied by absence, which would
 * otherwise match, and rank, every record in reach. That is negated words
 * alone (`-draft`), or a word joined with `or -word` (`acme or -vendor`).
 *
 * Ranking is `ts_rank_cd` with Postgres's default weights, so a title match
 * ranks above the same match in the body. Ties go to the newest change, then
 * the id, so a page's order is stable while nothing changes.
 *
 * Every query takes its workspace condition from `withinScope`. The snippet
 * is read in a second query, for the page's records only, through the scope
 * again.
 */

const CONFIG = sql.raw(`'english'::regconfig`)

/** Postgres's `simple` configuration: no stemming, so a half-typed word still matches the start of a stored one. */
const SIMPLE_CONFIG = sql.raw(`'simple'::regconfig`)

/**
 * `ts_headline` options: two short passages of the body, joined by an
 * ellipsis, each match between the control characters `snippet.ts` reads.
 * Constant: no input reaches it.
 */
const HEADLINE_OPTIONS = `StartSel=${SNIPPET_START}, StopSel=${SNIPPET_STOP}, MaxFragments=2, MaxWords=20, MinWords=8, FragmentDelimiter=" … "`

/** The same part of the body the index reads, so a snippet shows what matched. */
const indexedBody = sql`left(${record.body}, ${RECORD_SEARCH_BODY_CHARACTERS})`

const hitColumns = {
  id: record.id,
  workspaceId: record.workspaceId,
  type: record.type,
  title: record.title,
  status: record.status,
  ownerId: record.ownerId,
  archivedAt: record.archivedAt,
  updatedAt: record.updatedAt,
}

function filterConditions(scope: WorkspaceScope, filters: SearchFilters): SQL[] {
  const parts: SQL[] = [withinScope(scope, record, filters.workspaceId ?? undefined)]

  parts.push(inArray(record.type, [...filters.types]))

  if (filters.status !== null) {
    parts.push(eq(record.status, filters.status))
  }

  if (filters.ownerId !== null) {
    parts.push(eq(record.ownerId, filters.ownerId))
  }

  if (filters.tagId !== null) {
    // A record's tags are in its own workspace, so the record's scope covers them.
    parts.push(
      sql`exists (select 1 from ${recordTag} where ${recordTag.recordId} = ${record.id} and ${recordTag.workspaceId} = ${record.workspaceId} and ${recordTag.tagId} = ${filters.tagId})`,
    )
  }

  if (!filters.includeArchived) {
    parts.push(isNull(record.archivedAt))
  }

  return parts
}

/**
 * The records whose vector matches `tsquery`, in rank order. `numnode` > 0
 * keeps an empty query from matching. `querytree` is `T` when the query's
 * terms can all be satisfied by absence, as with `-draft` or
 * `acme or -vendor`, so that matches nothing too.
 */
function matching(db: DatabaseExecutor, scope: WorkspaceScope, filters: SearchFilters, tsquery: SQL, limit: number, offset: number) {
  return db
    .select(hitColumns)
    .from(record)
    .where(and(...filterConditions(scope, filters), sql`numnode(${tsquery}) > 0`, sql`querytree(${tsquery}) <> 'T'`, sql`${record.searchVector} @@ ${tsquery}`))
    .orderBy(sql`ts_rank_cd(${record.searchVector}, ${tsquery}) desc`, desc(record.updatedAt), asc(record.id))
    .limit(limit)
    .offset(offset)
}

/** The marked passage of each record's body, through the scope. Changes nothing. */
async function snippetsOf(db: DatabaseExecutor, scope: WorkspaceScope, ids: readonly string[], tsquery: SQL): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) {
    return new Map()
  }

  const rows = await db
    .select({ id: record.id, marked: sql<string>`ts_headline(${CONFIG}, ${indexedBody}, ${tsquery}, ${HEADLINE_OPTIONS})` })
    .from(record)
    .where(and(withinScope(scope, record), inArray(record.id, [...ids])))

  return new Map(rows.map((row) => [row.id, row.marked]))
}

async function search(db: DatabaseExecutor, scope: WorkspaceScope, query: SearchQuery): Promise<SearchHitPage> {
  const tsquery = sql`websearch_to_tsquery(${CONFIG}, ${query.text})`
  // One more than asked for says whether there is a next page. It gets no snippet: it is not returned.
  const found = await matching(db, scope, query, tsquery, query.limit + 1, query.offset)
  const hits = found.slice(0, query.limit)
  const snippets = await snippetsOf(
    db,
    scope,
    hits.map((hit) => hit.id),
    tsquery,
  )

  return { hits: hits.map((hit) => ({ ...hit, snippet: snippetSegments(snippets.get(hit.id) ?? '') })), more: found.length > query.limit }
}

async function suggest(db: DatabaseExecutor, scope: WorkspaceScope, query: SuggestQuery): Promise<readonly SearchHit[]> {
  const words = prefixQuery(query.text)

  if (words === null) {
    return []
  }

  // The last word as typed and as stemmed: "vendo" matches "vendor" only unstemmed, "running" matches "run" only stemmed.
  const prefix = sql`(to_tsquery(${CONFIG}, ${words.prefix}) || to_tsquery(${SIMPLE_CONFIG}, ${words.prefix}))`
  const tsquery = sql`(to_tsquery(${CONFIG}, ${words.complete}) && ${prefix})`

  return matching(db, scope, query, tsquery, query.limit, 0)
}

/** The Postgres index over `db`. */
export function postgresSearchIndex(db: DatabaseExecutor): SearchIndex {
  return {
    search: (scope, query) => search(db, scope, query),
    suggest: (scope, query) => suggest(db, scope, query),
  }
}
