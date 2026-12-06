import { useId, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { humanise } from '../records/fieldControls.ts'
import { formatTime, HIDDEN_OWNER_LABEL, statusLabel } from '../records/recordLabels.ts'
import { useRecordType, useWorkspaceTags } from '../records/useRecordType.ts'
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import type { Section } from '../shell/sections.ts'
import { useRail } from '../shell/sections.ts'
import { SEARCH_TEXT_MAX_CHARACTERS, searchRecords } from './searchApi.ts'
import type { SearchQuery, SearchResult } from './searchApi.ts'
import { searchRefusalMessage } from './searchMessages.ts'
import { foundRecordPath, searchQueryFrom, searchUrlParameters } from './searchPaths.ts'

const ANY = ''

/**
 * The search section: full-text search over every record the person can
 * read, in every workspace they reach unless they choose one (VEL-538). The
 * query and filters live in the URL, so a search can be shared, reloaded and
 * reached with Back.
 */
export function SearchPage({ section }: { readonly workspace: Workspace; readonly section: Section }) {
  const [params, setParams] = useSearchParams()
  const query = searchQueryFrom(params)
  const change = (next: SearchQuery): void => setParams(searchUrlParameters(next))

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        {section.label}
      </h1>
      {/* Keyed by the text, so Back or a new search from the header box shows it here too. */}
      <SearchForm key={query.q} query={query} onChange={change} />
      {query.q === '' ? (
        <p className="text-ink-muted">Type what you are looking for. Lumen searches titles, fields and text in every workspace you can open.</p>
      ) : (
        <SearchResults key={searchUrlParameters(query).toString()} query={query} />
      )}
    </div>
  )
}

/** How many search limits are on, apart from the text itself. */
function activeSearchFilters(query: SearchQuery): number {
  return (query.workspace === null ? 0 : 1) + (query.type === null ? 0 : 1) + (query.status === null ? 0 : 1) + (query.tag === null ? 0 : 1) + (query.includeArchived ? 1 : 0)
}

/** The text and filters. Each filter change searches again; the text searches on submit. The limits stay closed until asked for. */
function SearchForm({ query, onChange }: { readonly query: SearchQuery; readonly onChange: (next: SearchQuery) => void }) {
  const { session } = useSignedInSession()
  const rail = useRail()
  const panelId = useId()
  const [draft, setDraft] = useState(query.q)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const active = activeSearchFilters(query)
  // The types a section lists, in rail order. A type no section lists has no screen to open.
  const types = [...new Set(rail.sections.flatMap((item) => (item.shows.kind === 'records' ? [item.shows.recordType] : [])))]

  return (
    <form
      role="search"
      aria-label="Search records"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-5"
      onSubmit={(event) => {
        event.preventDefault()
        onChange({ ...query, q: draft.trim() })
      }}
    >
      <div className="flex gap-2">
        <Label className="flex-1">
          Search for
          <Input type="search" value={draft} maxLength={SEARCH_TEXT_MAX_CHARACTERS} onChange={(event) => setDraft(event.target.value)} />
        </Label>
        <Button type="submit" className="self-end">
          Search
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="self-end"
          aria-expanded={filtersOpen}
          aria-controls={panelId}
          onClick={() => setFiltersOpen((current) => !current)}
        >
          {active === 0 ? 'Filter' : `Filter (${active})`}
        </Button>
      </div>
      {filtersOpen ? (
      <div id={panelId} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Label>
          Workspace
          <Select
            value={query.workspace ?? ANY}
            onChange={(event) => onChange({ ...query, workspace: event.target.value === ANY ? null : event.target.value, tag: null })}
          >
            <option value={ANY}>Every workspace</option>
            {session.workspaces.map((workspace) => (
              <option key={workspace.slug} value={workspace.slug}>
                {workspace.name}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          Kind
          <Select value={query.type ?? ANY} onChange={(event) => onChange({ ...query, type: event.target.value === ANY ? null : event.target.value, status: null })}>
            <option value={ANY}>Any kind</option>
            {types.map((type) => (
              <option key={type} value={type}>
                {humanise(type)}
              </option>
            ))}
          </Select>
        </Label>
        {query.type === null ? null : <StatusFilter key={query.type} typeName={query.type} value={query.status} onChange={(status) => onChange({ ...query, status })} />}
        {query.workspace === null ? null : (
          <TagFilter key={query.workspace} workspaceSlug={query.workspace} value={query.tag} onChange={(tag) => onChange({ ...query, tag })} />
        )}
      </div>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" className="size-4 accent-accent" checked={query.includeArchived} onChange={(event) => onChange({ ...query, includeArchived: event.target.checked })} />
        Include archived
      </label>
      </div>
      ) : null}
    </form>
  )
}

/** The statuses of the chosen type, read from the types API. */
function StatusFilter({ typeName, value, onChange }: { readonly typeName: string; readonly value: string | null; readonly onChange: (status: string | null) => void }) {
  const type = useRecordType(typeName)

  if (type.kind !== 'loaded') {
    return <ReadStatus state={type} what="the statuses" />
  }

  return (
    <Label>
      Status
      <Select value={value ?? ANY} onChange={(event) => onChange(event.target.value === ANY ? null : event.target.value)}>
        <option value={ANY}>Any status</option>
        {type.value.described.type.statuses.map((status) => (
          <option key={status} value={status}>
            {statusLabel(status)}
          </option>
        ))}
      </Select>
    </Label>
  )
}

/** The chosen workspace's tags, archived ones included: records keep them. */
function TagFilter({ workspaceSlug, value, onChange }: { readonly workspaceSlug: string; readonly value: string | null; readonly onChange: (tag: string | null) => void }) {
  const tags = useWorkspaceTags(workspaceSlug)

  if (tags.kind !== 'loaded') {
    return <ReadStatus state={tags} what="the tags" />
  }

  return (
    <Label>
      Tag
      <Select value={value ?? ANY} onChange={(event) => onChange(event.target.value === ANY ? null : event.target.value)}>
        <option value={ANY}>Any tag</option>
        {tags.value.map((tag) => (
          <option key={tag.id} value={tag.name}>
            {tag.archived ? `${tag.name} (archived)` : tag.name}
          </option>
        ))}
      </Select>
    </Label>
  )
}

/** Pages loaded after the first. */
interface MoreResults {
  readonly results: readonly SearchResult[]
  readonly nextCursor: string | null
}

/**
 * The results of a later page not already shown. Pages are read by offset,
 * so a record whose rank or update time changed between pages can come
 * again. Pure.
 */
function unseen(shown: readonly SearchResult[], page: readonly SearchResult[]): readonly SearchResult[] {
  const ids = new Set(shown.map((result) => result.id))

  return page.filter((result) => !ids.has(result.id))
}

/** The first page of results, then each page "Load more" asks for. Keyed by the query, so a new search starts afresh. */
function SearchResults({ query }: { readonly query: SearchQuery }) {
  const first = useApiRead((signal) => searchRecords(query, null, signal), searchUrlParameters(query).toString())
  const [more, setMore] = useState<MoreResults | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [notice, setNotice] = useState<NoticeValue | null>(null)

  if (first.state.kind === 'refused') {
    return (
      <p role="alert" className="text-danger">
        Could not search: {searchRefusalMessage(first.state.error)}
      </p>
    )
  }

  if (first.state.kind !== 'loaded') {
    return <ReadStatus state={first.state} what="the results" />
  }

  const results = [...first.state.value.results, ...(more?.results ?? [])]
  const nextCursor = more === null ? first.state.value.nextCursor : more.nextCursor

  const loadMore = async (cursor: string): Promise<void> => {
    setLoadingMore(true)
    setNotice(null)

    try {
      const result = await searchRecords(query, cursor)

      if (result.kind === 'refused') {
        setNotice({ tone: 'error', text: searchRefusalMessage(result.error) })
        return
      }

      setMore({ results: [...(more?.results ?? []), ...unseen(results, result.value.results)], nextCursor: result.value.nextCursor })
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: `Could not load more results: ${messageOf(error)}` })
    } finally {
      setLoadingMore(false)
    }
  }

  if (results.length === 0) {
    return <p className="text-ink-muted">Nothing matches “{query.q}”.</p>
  }

  return (
    <>
      <ol aria-label="Results" className="flex flex-col gap-3">
        {results.map((result) => (
          <ResultItem key={result.id} result={result} />
        ))}
      </ol>
      <Notice notice={notice} />
      {nextCursor === null ? null : (
        <div>
          <Button variant="secondary" disabled={loadingMore} aria-busy={loadingMore} onClick={() => void loadMore(nextCursor)}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </>
  )
}

/** One match: its title, where it lives, who owns it, its tags and the matched words in context. */
function ResultItem({ result }: { readonly result: SearchResult }) {
  const path = foundRecordPath(useRail(), result)
  const owner = result.owner === null ? 'None' : (result.owner.name ?? HIDDEN_OWNER_LABEL)

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        {path === null ? (
          <span className="font-medium text-ink">{result.title}</span>
        ) : (
          <Link className="font-medium text-accent underline-offset-2 hover:underline" to={path}>
            {result.title}
          </Link>
        )}
        <Badge>{statusLabel(result.status)}</Badge>
        {result.archived ? <Badge tone="warning">Archived</Badge> : null}
      </div>
      <p className="text-sm text-ink-muted">
        {humanise(result.type)} in {result.workspace.name}. Owner: {owner}. Tags: {result.tags.length === 0 ? 'None' : result.tags.join(', ')}. Updated{' '}
        {formatTime(result.updatedAt)}.
      </p>
      {result.snippet.length === 0 ? null : (
        <p className="text-sm text-ink">
          {result.snippet.map((segment, index) =>
            // Segments never change order for one result, so the index is a stable key.
            segment.match ? (
              <mark key={index} className="rounded-sm bg-warning-soft px-0.5 text-ink">
                {segment.text}
              </mark>
            ) : (
              <span key={index}>{segment.text}</span>
            ),
          )}
        </p>
      )}
    </li>
  )
}
