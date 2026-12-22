import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { refusalMessage } from '../api/refusalMessages.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { fetchMembers } from '../api/workspaceApi.ts'
import { Button } from '../components/ui/button.tsx'
import { actorLabel, contentRemovedLabel, isLinkSource, surfaceLabel } from '../records/historyLabels.ts'
import { fetchRecordTypeNames } from '../records/recordApi.ts'
import { recordPath } from '../records/recordSections.ts'
import type { Workspace } from '../session/session.ts'
import { sectionForRecordType, useRail } from '../shell/sections.ts'
import type { Rail } from '../shell/sections.ts'
import { fetchActivity } from './activityApi.ts'
import type { ActivityChange, ActivityFeed, ActivityQuery } from './activityApi.ts'
import {
  FILTER_DAY_MAX,
  FILTER_DAY_MIN,
  NO_FILTERS,
  SURFACE_OPTIONS,
  WHO_AGENTS,
  WHO_EVERYONE,
  actionLabel,
  activityQueryFor,
  dateProblem,
  hasActiveFilters,
  hiddenChangesLabel,
  isAgentChange,
  memberWho,
  typeLabel,
} from './activityFilters.ts'
import type { ActivityFilters } from './activityFilters.ts'

/**
 * The span a loaded feed covers, as ISO 8601 instants. Later pages reuse the
 * first page's span, so a page requested later never shifts the window.
 */
interface FeedSpan {
  readonly from: string
  readonly to: string
}

type FeedState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string }
  | {
      readonly kind: 'loaded'
      readonly span: FeedSpan
      /** Null when the filters leave no count to give. */
      readonly hiddenCount: number | null
      readonly changes: readonly ActivityChange[]
      readonly nextCursor: string | null
      readonly loadingMore: boolean
      readonly moreFailed: string | null
    }

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function loadedFrom(feed: ActivityFeed): FeedState {
  return {
    kind: 'loaded',
    span: feed.window,
    hiddenCount: feed.hiddenCount,
    changes: feed.changes,
    nextCursor: feed.nextCursor,
    loadingMore: false,
    moreFailed: null,
  }
}

function olderQuery(workspaceSlug: string, filters: ActivityFilters, cursor: string, span: FeedSpan): ActivityQuery {
  return { ...activityQueryFor(workspaceSlug, filters, cursor), from: span.from, to: span.to }
}

function ChangeEntry({ change, workspaceSlug, rail }: { readonly change: ActivityChange; readonly workspaceSlug: string; readonly rail: Rail }) {
  const section = sectionForRecordType(rail, change.recordType)

  return (
    <li className="flex flex-col gap-2 border-t border-border py-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <time className="text-sm text-ink-muted" dateTime={change.createdAt}>
          {timeFormat.format(new Date(change.createdAt))}
        </time>
        {section === undefined ? (
          <span className="font-medium text-ink">{change.title}</span>
        ) : (
          <Link className="font-medium text-ink underline-offset-4 hover:underline" to={recordPath(workspaceSlug, section.slug, change.recordId)}>
            {change.title}
          </Link>
        )}
        <span className="text-sm text-ink-muted">
          {typeLabel(change.recordType)} · {change.status}
          {change.archived ? ' · archived' : ''}
        </span>
        <span className="text-sm text-ink">{actionLabel(change.action)}</span>
      </div>
      <p className="text-sm text-ink">
        {isAgentChange(change) ? (
          <span className="mr-2 rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">Agent</span>
        ) : null}
        {actorLabel(change.actor)} · {surfaceLabel(change.surface)}
      </p>
      {change.redactedAt === null ? null : <p className="text-ink-muted">{contentRemovedLabel(change.redactedAt)}</p>}
      {change.summary === null ? null : <p className="text-ink">{change.summary}</p>}
      <p className="text-sm text-ink-muted">
        {`Revision ${change.revision}`}
        {change.revertedFrom === null ? '' : `, reverted to revision ${change.revertedFrom}`}
      </p>
      {change.sources.length === 0 ? null : (
        <div className="text-sm">
          <p className="text-ink-muted">Sources</p>
          <ul className="mt-1 flex flex-col gap-1">
            {change.sources.map((source, index) => (
              <li key={`${index}:${source}`}>
                {isLinkSource(source) ? (
                  <a className="text-ink underline underline-offset-4" href={source} target="_blank" rel="noopener noreferrer">
                    {source}
                  </a>
                ) : (
                  source
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  )
}

/**
 * What changed in one workspace, newest first (VEL-551). A person sees the
 * changes to records they can see, and can filter them by type, surface, who
 * made them and a date window. Keyed by workspace in the screen that shows it.
 */
export function ActivityPage({ workspace }: { readonly workspace: Workspace }) {
  const rail = useRail()
  const [filters, setFilters] = useState<ActivityFilters>(NO_FILTERS)
  const [state, setState] = useState<FeedState>({ kind: 'loading' })
  // The "Load older changes" request in flight, if any. A filter change aborts it,
  // so an older page of the previous filters never joins the new feed.
  const olderRequest = useRef<AbortController | null>(null)
  // A date still being typed can be one no request can carry, so nothing is asked for until it is fixed.
  const problem = dateProblem(filters)
  const members = useApiRead((signal) => fetchMembers(workspace.slug, signal), workspace.slug)
  const recordTypes = useApiRead((signal) => fetchRecordTypeNames(signal), 'record-types')

  useEffect(() => {
    if (problem !== null) {
      return
    }

    const controller = new AbortController()

    fetchActivity(activityQueryFor(workspace.slug, filters, null), controller.signal).then(
      (result) => {
        if (controller.signal.aborted) {
          return
        }

        setState(result.kind === 'ok' ? loadedFrom(result.value) : { kind: 'refused', message: refusalMessage(result.error) })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'failed', message: messageOf(error) })
        }
      },
    )

    return () => {
      controller.abort()
      olderRequest.current?.abort()
      olderRequest.current = null
    }
  }, [workspace.slug, filters, problem])

  const loadOlder = useCallback((query: ActivityQuery) => {
    olderRequest.current?.abort()
    const controller = new AbortController()
    olderRequest.current = controller

    setState((previous) => (previous.kind === 'loaded' ? { ...previous, loadingMore: true, moreFailed: null } : previous))
    fetchActivity(query, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) {
          return
        }

        setState((previous) => {
          if (previous.kind !== 'loaded') {
            return previous
          }

          return result.kind === 'ok'
            ? {
                ...previous,
                changes: [...previous.changes, ...result.value.changes],
                nextCursor: result.value.nextCursor,
                loadingMore: false,
                moreFailed: null,
              }
            : { ...previous, loadingMore: false, moreFailed: refusalMessage(result.error) }
        })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState((previous) => (previous.kind === 'loaded' ? { ...previous, loadingMore: false, moreFailed: messageOf(error) } : previous))
        }
      },
    )
  }, [])

  function changeFilters(next: ActivityFilters) {
    setState({ kind: 'loading' })
    setFilters(next)
  }

  const memberOptions = members.state.kind === 'loaded' ? members.state.value : []
  const typeOptions = recordTypes.state.kind === 'loaded' ? recordTypes.state.value : []
  const peopleUnavailable = members.state.kind === 'failed' || members.state.kind === 'refused'
  const nextQuery =
    problem === null && state.kind === 'loaded' && state.nextCursor !== null ? olderQuery(workspace.slug, filters, state.nextCursor, state.span) : null

  return (
    <div className="flex flex-col gap-6">
      <div>
        {/* Focusable from script only: the shell moves focus here after navigation. */}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          Activity
        </h1>
        <p className="mt-2 text-ink-muted">What changed in {workspace.name}, newest first. You see only the records you can see.</p>
      </div>

      <div role="group" aria-label="Filter changes" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          Type
          <select
            className="rounded-md border border-border bg-surface px-3 py-2"
            value={filters.recordType}
            onChange={(event) => changeFilters({ ...filters, recordType: event.target.value })}
          >
            <option value="">All types</option>
            {typeOptions.map((name) => (
              <option key={name} value={name}>
                {typeLabel(name)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          Surface
          <select
            className="rounded-md border border-border bg-surface px-3 py-2"
            value={filters.surface}
            onChange={(event) => changeFilters({ ...filters, surface: event.target.value })}
          >
            <option value="">All surfaces</option>
            {SURFACE_OPTIONS.map((surface) => (
              <option key={surface} value={surface}>
                {surfaceLabel(surface)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          Who
          <select
            className="rounded-md border border-border bg-surface px-3 py-2"
            value={filters.who}
            onChange={(event) => changeFilters({ ...filters, who: event.target.value })}
          >
            <option value={WHO_EVERYONE}>Everyone</option>
            <option value={WHO_AGENTS}>Agents only</option>
            {memberOptions.map((member) => (
              <option key={member.accountId} value={memberWho(member.accountId)}>
                {member.name.length > 0 ? member.name : member.email}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          From
          <input
            type="date"
            className="rounded-md border border-border bg-surface px-3 py-2"
            min={FILTER_DAY_MIN}
            max={FILTER_DAY_MAX}
            value={filters.from}
            onChange={(event) => changeFilters({ ...filters, from: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          To
          <input
            type="date"
            className="rounded-md border border-border bg-surface px-3 py-2"
            min={FILTER_DAY_MIN}
            max={FILTER_DAY_MAX}
            value={filters.to}
            onChange={(event) => changeFilters({ ...filters, to: event.target.value })}
          />
        </label>
      </div>

      {peopleUnavailable ? (
        <p className="text-sm text-ink-muted">The list of people could not load, so you can filter by everyone or by agents only.</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-ink-muted">Dates include the whole day, in your local time. Empty dates mean the last seven days.</p>
        {hasActiveFilters(filters) ? (
          <Button variant="secondary" onClick={() => changeFilters(NO_FILTERS)}>
            Clear filters
          </Button>
        ) : null}
      </div>

      <div role="status">
        {problem === null ? null : <p className="text-danger">{problem}</p>}
        {problem === null && state.kind === 'loading' ? <p className="text-ink-muted">Loading the activity feed…</p> : null}
        {state.kind === 'failed' ? <p className="text-danger">Could not load the activity feed: {state.message}</p> : null}
        {state.kind === 'refused' ? <p className="text-danger">{state.message}</p> : null}
      </div>

      {state.kind === 'loaded' ? (
        <>
          <p className="text-sm text-ink-muted">
            Changes from {timeFormat.format(new Date(state.span.from))} to {timeFormat.format(new Date(state.span.to))}.
          </p>
          {state.hiddenCount !== null && state.hiddenCount > 0 ? <p className="text-sm text-ink-muted">{hiddenChangesLabel(state.hiddenCount)}</p> : null}

          {state.changes.length === 0 ? (
            <p className="text-ink-muted">No changes in this window.</p>
          ) : (
            <ol className="flex flex-col">
              {state.changes.map((change) => (
                <ChangeEntry key={`${change.recordId}:${change.revision}`} change={change} workspaceSlug={workspace.slug} rail={rail} />
              ))}
            </ol>
          )}

          {state.moreFailed !== null ? <p className="text-danger">Could not load older changes: {state.moreFailed}</p> : null}

          {nextQuery !== null ? (
            <div className="flex flex-wrap gap-3">
              <Button
                variant="secondary"
                disabled={state.loadingMore}
                onClick={() => {
                  if (nextQuery !== null) {
                    loadOlder(nextQuery)
                  }
                }}
              >
                {state.loadingMore ? 'Loading…' : 'Load older changes'}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
