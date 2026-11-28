import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'

import { fetchAdminWorkspaces } from '../api/adminApi.ts'
import type { ApiResult } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { NotFoundPage } from '../pages/NotFoundPage.tsx'
import { returnPathFrom } from '../pages/statusPageState.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { describeActor, describeDetails, fetchAuditLog } from './auditLog.ts'
import type { AuditLogEntry } from './auditLog.ts'

type LogState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'not_found' }
  | {
      readonly kind: 'loaded'
      readonly entries: readonly AuditLogEntry[]
      readonly nextCursor: string | null
      readonly loadingMore: boolean
      readonly moreFailed: string | null
    }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const ALL_ENTRIES = ''

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

function EntryRow({ entry }: { readonly entry: AuditLogEntry }) {
  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-4 whitespace-nowrap">
        <time dateTime={entry.occurredAt}>{timeFormat.format(new Date(entry.occurredAt))}</time>
      </td>
      <td className="py-2 pr-4 font-mono text-xs">{entry.action}</td>
      <td className="py-2 pr-4">{describeActor(entry)}</td>
      <td className="py-2 pr-4">{entry.workspace === null ? '–' : (entry.workspace.slug ?? entry.workspace.id)}</td>
      <td className="py-2 pr-4 uppercase">{entry.surface}</td>
      <td className="py-2 pr-4 text-ink-muted">{describeDetails(entry)}</td>
      <td className="py-2 font-mono text-xs">{entry.clientReportedIp ?? '–'}</td>
    </tr>
  )
}

/**
 * A plain, read-only list of the audit log, newest first. Platform admins see
 * every entry; workspace owners see their workspaces' entries. The server
 * decides, and a person it refuses sees "Page not found". Linked from the
 * account menu.
 */
export function AuditLogPage() {
  const { session } = useSignedInSession()
  const returnPath = returnPathFrom(useLocation().state)
  const [workspace, setWorkspace] = useState(ALL_ENTRIES)
  const [state, setState] = useState<LogState>({ kind: 'loading' })
  // The "Load older entries" request in flight, if any. Changing the filter
  // aborts it, so an older page of the previous filter never lands in the new list.
  const loadMoreRequest = useRef<AbortController | null>(null)
  // An owner filters by the workspaces they own. A platform admin may read
  // every workspace's entries, so they filter by any workspace, listed by the
  // admin routes. Until that list arrives, the owned ones stand in.
  const adminWorkspaces = useApiRead(
    (signal): Promise<ApiResult<readonly { readonly id: string; readonly slug: string; readonly name: string }[]>> =>
      session.platformAdmin ? fetchAdminWorkspaces(signal) : Promise.resolve({ kind: 'ok', status: 200, value: [] }),
    session.platformAdmin ? 'admin' : 'owner',
  )
  const ownedWorkspaces =
    session.platformAdmin && adminWorkspaces.state.kind === 'loaded'
      ? adminWorkspaces.state.value
      : session.workspaces.filter((candidate) => candidate.role === 'owner')

  useEffect(() => {
    const controller = new AbortController()

    fetchAuditLog({ workspace: workspace === ALL_ENTRIES ? null : workspace, cursor: null }, controller.signal).then(
      (lookup) => {
        if (controller.signal.aborted) {
          return
        }

        setState(
          lookup.kind === 'not_found'
            ? { kind: 'not_found' }
            : { kind: 'loaded', entries: lookup.page.entries, nextCursor: lookup.page.nextCursor, loadingMore: false, moreFailed: null },
        )
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'failed', message: messageOf(error) })
        }
      },
    )

    return () => {
      controller.abort()
      loadMoreRequest.current?.abort()
      loadMoreRequest.current = null
    }
  }, [workspace])

  const loadMore = useCallback(
    (cursor: string) => {
      loadMoreRequest.current?.abort()
      const controller = new AbortController()
      loadMoreRequest.current = controller

      setState((previous) => (previous.kind === 'loaded' ? { ...previous, loadingMore: true, moreFailed: null } : previous))
      fetchAuditLog({ workspace: workspace === ALL_ENTRIES ? null : workspace, cursor }, controller.signal).then(
        (lookup) => {
          if (controller.signal.aborted) {
            return
          }

          setState((previous) => {
            if (previous.kind !== 'loaded') {
              return previous
            }

            return lookup.kind === 'not_found'
              ? { kind: 'not_found' }
              : {
                  kind: 'loaded',
                  entries: [...previous.entries, ...lookup.page.entries],
                  nextCursor: lookup.page.nextCursor,
                  loadingMore: false,
                  moreFailed: null,
                }
          })
        },
        (error: unknown) => {
          if (controller.signal.aborted) {
            return
          }

          setState((previous) => (previous.kind === 'loaded' ? { ...previous, loadingMore: false, moreFailed: messageOf(error) } : previous))
        },
      )
    },
    [workspace],
  )

  // The first load decides whether this person may see the log at all.
  if (state.kind === 'not_found' && workspace === ALL_ENTRIES) {
    return <NotFoundPage />
  }

  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-8">
      <p className="text-sm font-semibold tracking-wide text-accent">Lumen</p>
      <h1 className="mt-2 text-2xl font-semibold text-ink">Audit log</h1>
      <p className="mt-2 text-ink-muted">Every sign-in, invitation and workspace change. Entries cannot be changed or deleted.</p>

      {ownedWorkspaces.length > 0 ? (
        <label className="mt-6 flex max-w-sm flex-col gap-1 text-sm font-medium text-ink">
          Workspace
          <select
            className="rounded-md border border-border bg-surface px-3 py-2"
            value={workspace}
            onChange={(event) => {
              setState({ kind: 'loading' })
              setWorkspace(event.target.value)
            }}
          >
            <option value={ALL_ENTRIES}>All entries you can see</option>
            {ownedWorkspaces.map((option) => (
              <option key={option.id} value={option.slug}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="mt-6" role="status">
        {state.kind === 'loading' ? <p className="text-ink-muted">Loading the audit log…</p> : null}
        {state.kind === 'failed' ? <p className="text-danger">Could not load the audit log: {state.message}</p> : null}
        {state.kind === 'not_found' ? <p className="text-ink-muted">You cannot see this workspace's audit log.</p> : null}
        {state.kind === 'loaded' && state.entries.length === 0 ? <p className="text-ink-muted">No entries yet.</p> : null}
      </div>

      {state.kind === 'loaded' && state.entries.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-ink">
            <thead>
              <tr className="text-ink-muted">
                <th scope="col" className="py-2 pr-4 font-medium">When</th>
                <th scope="col" className="py-2 pr-4 font-medium">Action</th>
                <th scope="col" className="py-2 pr-4 font-medium">Who</th>
                <th scope="col" className="py-2 pr-4 font-medium">Workspace</th>
                <th scope="col" className="py-2 pr-4 font-medium">Surface</th>
                <th scope="col" className="py-2 pr-4 font-medium">Details</th>
                <th scope="col" className="py-2 font-medium">Client-reported IP</th>
              </tr>
            </thead>
            <tbody>
              {state.entries.map((entry) => (
                <EntryRow key={entry.id} entry={entry} />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {state.kind === 'loaded' && state.moreFailed !== null ? (
        <p className="mt-4 text-danger">Could not load older entries: {state.moreFailed}</p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-3">
        {state.kind === 'loaded' && state.nextCursor !== null ? (
          <Button variant="secondary" disabled={state.loadingMore} onClick={() => state.nextCursor !== null && loadMore(state.nextCursor)}>
            {state.loadingMore ? 'Loading…' : 'Load older entries'}
          </Button>
        ) : null}
        <Link className={buttonVariants({ variant: 'secondary' })} to={returnPath}>
          Back to Lumen
        </Link>
      </div>
    </main>
  )
}
