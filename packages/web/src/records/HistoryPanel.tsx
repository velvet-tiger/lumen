import { useState } from 'react'
import type { ReactNode } from 'react'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { PanelHeading, PanelSubheading } from './panelHeadings.tsx'
import type { FieldControl } from './fieldControls.ts'
import {
  actorLabel,
  contentRemovedLabel,
  DELETED_FAR_END_LABEL,
  HIDDEN_LINK_PROVENANCE_LABEL,
  hiddenRevisionsLabel,
  isLinkSource,
  linkChangeActionLabel,
  NO_LINK_CHANGES_LABEL,
  surfaceLabel,
} from './historyLabels.ts'
import { FarEnd } from './LinksPanel.tsx'
import { fetchLinkChanges, fetchRevisions, revertRecord } from './recordApi.ts'
import type { LinkChange, LumenRecord, OwnerCandidate, RevisionSummary } from './recordApi.ts'
import { formatTime } from './recordLabels.ts'
import { linkChangesRefusalMessage, recordRefusalMessage, revertRefusalMessage } from './recordMessages.ts'
import { RevisionCompare } from './RevisionCompare.tsx'

interface HistoryProps {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  readonly controls: readonly FieldControl[]
  readonly candidates: readonly OwnerCandidate[]
  /** The person is an editor or owner here. */
  readonly writable: boolean
  /** Reads the record again, after a revert or when a revert found it stale. */
  readonly onChanged: () => void
  /** Goes up each time the Links panel makes or removes a link, which leaves the record's revision as it was. */
  readonly linksVersion: number
}

/** Older pages loaded with "Load more", for the history read under `key`. */
interface OlderPages {
  readonly key: string
  readonly revisions: readonly RevisionSummary[]
  readonly nextCursor: string | null
}

/**
 * A record's history (ADR-0013): each revision with its number, time, who
 * made it, where from, the summary and the sources. A person picks two to
 * compare. Editors and owners revert to an earlier one after confirming; a
 * revert is a new revision, and sends the record's current revision, so a
 * newer save is never overwritten. Viewers see no revert controls, and are
 * told how many revisions are hidden from them.
 */
export function HistoryPanel({ workspaceSlug, record, controls, candidates, writable, onChanged, linksVersion }: HistoryProps) {
  // Keyed on the revision, so any change to the record reads the history again.
  const key = `${workspaceSlug}:${record.id}:history:${record.revision}`
  const first = useApiRead((signal) => fetchRevisions(workspaceSlug, record.id, { cursor: null }, signal), key)
  const [older, setOlder] = useState<OlderPages | null>(null)
  const [selected, setSelected] = useState<readonly number[]>([])
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const { busy, run } = useInFlight()

  const loadMore = (cursor: string): Promise<void> =>
    run('more', async () => {
      try {
        const result = await fetchRevisions(workspaceSlug, record.id, { cursor })

        if (result.kind === 'refused') {
          setNotice({ tone: 'error', text: recordRefusalMessage(result.error) })
          return
        }

        const earlier = older?.key === key ? older.revisions : []
        setOlder({ key, revisions: [...earlier, ...result.value.revisions], nextCursor: result.value.nextCursor })
      } catch (error: unknown) {
        setNotice({ tone: 'error', text: messageOf(error) })
      }
    })

  const revert = async (toRevision: number): Promise<void> => {
    try {
      const result = await revertRecord(workspaceSlug, record.id, record.revision, toRevision)

      if (result.kind === 'saved') {
        setNotice({ tone: 'success', text: `Reverted to revision ${toRevision}. This is now revision ${result.record.revision}.` })
      } else if (result.kind === 'stale') {
        setNotice({ tone: 'error', text: `${recordRefusalMessage('stale')} The newer version is shown now.` })
      } else {
        setNotice({ tone: 'error', text: revertRefusalMessage(result.error, result.issues) })
        return
      }
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: messageOf(error) })
      return
    }

    setSelected([])
    onChanged()
  }

  const toggle = (revision: number, on: boolean): void =>
    setSelected((previous) => (on ? [...previous.filter((candidate) => candidate !== revision), revision].slice(-2) : previous.filter((candidate) => candidate !== revision)))

  // One element in one place, so it keeps its state while the revisions load.
  const linkChanges = <LinkChanges workspaceSlug={workspaceSlug} record={record} linksVersion={linksVersion} />

  if (first.state.kind !== 'loaded') {
    return (
      <HistorySection linkChanges={linkChanges} compare={null}>
        <ReadStatus state={first.state} what="the history" />
      </HistorySection>
    )
  }

  const page = first.state.value
  const more = older?.key === key ? older : null
  const revisions = [...page.revisions, ...(more?.revisions ?? [])]
  const nextCursor = more === null ? page.nextCursor : more.nextCursor
  const canRevert = writable && record.archivedAt === null
  const [a, b] = selected

  return (
    <HistorySection
      linkChanges={linkChanges}
      compare={
        a !== undefined && b !== undefined ? (
          <RevisionCompare workspaceSlug={workspaceSlug} recordId={record.id} revisions={[a, b]} controls={controls} candidates={candidates} />
        ) : (
          <p className="text-sm text-ink-muted">Tick two revisions to compare them.</p>
        )
      }
    >
      <Notice notice={notice} />
      {page.hiddenCount > 0 ? <p className="text-sm text-ink-muted">{hiddenRevisionsLabel(page.hiddenCount)}</p> : null}
      {revisions.length === 0 ? (
        <p className="text-ink-muted">No revisions to show.</p>
      ) : (
        <ol aria-label="Revisions" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
          {revisions.map((revision) => (
            <RevisionItem
              key={revision.revision}
              revision={revision}
              current={revision.revision === record.revision}
              selected={selected.includes(revision.revision)}
              onToggle={(on) => toggle(revision.revision, on)}
              canRevert={canRevert}
              onRevert={() => revert(revision.revision)}
            />
          ))}
        </ol>
      )}
      {nextCursor === null ? null : (
        <div>
          <Button variant="secondary" disabled={busy !== null} aria-busy={busy !== null} onClick={() => void loadMore(nextCursor)}>
            Load more
          </Button>
        </div>
      )}
    </HistorySection>
  )
}

/**
 * The history: the revisions, then the compare view or its hint, right under the revisions' checkboxes, then
 * the link changes. Each has its own slot, so the link changes keep their place, and their state, however
 * the revisions read.
 */
function HistorySection({ children, linkChanges, compare }: { readonly children: ReactNode; readonly linkChanges: ReactNode; readonly compare: ReactNode }) {
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <PanelHeading id="history-heading" className="text-sm font-semibold text-ink">
        History
      </PanelHeading>
      {children}
      {compare}
      {linkChanges}
    </section>
  )
}

function RevisionItem({
  revision,
  current,
  selected,
  onToggle,
  canRevert,
  onRevert,
}: {
  readonly revision: RevisionSummary
  readonly current: boolean
  readonly selected: boolean
  readonly onToggle: (on: boolean) => void
  readonly canRevert: boolean
  readonly onRevert: () => Promise<void>
}) {
  const label = `Revision ${revision.revision}`

  return (
    <li aria-label={label} className="flex flex-col gap-1 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-semibold text-ink">
            {label}
            {current ? ' (current)' : ''}
          </span>
          <span className="text-ink-muted">{formatTime(revision.createdAt)}</span>
          <span className="text-ink">{actorLabel(revision.actor)}</span>
          <span className="text-ink-muted">via {surfaceLabel(revision.surface)}</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" className="size-4 accent-accent" checked={selected} onChange={(event) => onToggle(event.target.checked)} />
            Compare
          </label>
          {canRevert && !current && revision.redactedAt === null ? (
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="secondary">
                  Revert to this revision
                </Button>
              }
              title={`Revert to revision ${revision.revision}?`}
              description="Its title, short name, status, owner, body, fields, classification, review date and tags come back as a new revision. Links, the archive state and a page’s place in the handbook stay as they are. Nothing is lost: every revision stays in the history."
              confirmLabel="Revert"
              onConfirm={onRevert}
            />
          ) : null}
        </div>
      </div>
      {revision.revertedFrom === null ? null : <p className="text-ink-muted">Reverted to revision {revision.revertedFrom}.</p>}
      {revision.redactedAt === null ? null : <p className="text-ink-muted">{contentRemovedLabel(revision.redactedAt)}</p>}
      {revision.summary === null ? null : <p className="text-ink">{revision.summary}</p>}
      {revision.sources.length === 0 ? null : <Sources sources={revision.sources} />}
    </li>
  )
}

/** Older pages of link changes loaded with "Load more", for the read under `key`. */
interface OlderLinkChanges {
  readonly key: string
  readonly changes: readonly LinkChange[]
  readonly nextCursor: string | null
}

/**
 * The links made and removed from or to the record (ADR-0018): links are not
 * part of a revision, so they have their own list. Each change says what was
 * linked or unlinked, who did it, where from, why and from what. A change
 * made from a record the person cannot see shows none of that. Read again
 * when the record changes and when the Links panel changes a link.
 */
function LinkChanges({ workspaceSlug, record, linksVersion }: { readonly workspaceSlug: string; readonly record: LumenRecord; readonly linksVersion: number }) {
  const key = `${workspaceSlug}:${record.id}:link-changes:${record.revision}:${linksVersion}`
  const first = useApiRead((signal) => fetchLinkChanges(workspaceSlug, record.id, { cursor: null }, signal), key)
  const [older, setOlder] = useState<OlderLinkChanges | null>(null)
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const { busy, run } = useInFlight()

  const loadMore = (cursor: string): Promise<void> =>
    run('more-link-changes', async () => {
      try {
        const result = await fetchLinkChanges(workspaceSlug, record.id, { cursor })

        if (result.kind === 'refused') {
          setNotice({ tone: 'error', text: linkChangesRefusalMessage(result.error) })
          return
        }

        const earlier = older?.key === key ? older.changes : []
        setOlder({ key, changes: [...earlier, ...result.value.changes], nextCursor: result.value.nextCursor })
      } catch (error: unknown) {
        setNotice({ tone: 'error', text: messageOf(error) })
      }
    })

  return (
    <section aria-labelledby="link-changes-heading" className="flex flex-col gap-3">
      <PanelSubheading id="link-changes-heading" className="text-sm font-semibold text-ink">
        Link changes
      </PanelSubheading>
      {first.state.kind !== 'loaded' ? (
        <ReadStatus state={first.state} what="the link changes" />
      ) : (
        <LinkChangeList
          changes={[...first.state.value.changes, ...(older?.key === key ? older.changes : [])]}
          nextCursor={older?.key === key ? older.nextCursor : first.state.value.nextCursor}
          busy={busy !== null}
          notice={notice}
          onLoadMore={(cursor) => void loadMore(cursor)}
        />
      )}
    </section>
  )
}

function LinkChangeList({
  changes,
  nextCursor,
  busy,
  notice,
  onLoadMore,
}: {
  readonly changes: readonly LinkChange[]
  readonly nextCursor: string | null
  readonly busy: boolean
  readonly notice: NoticeValue | null
  readonly onLoadMore: (cursor: string) => void
}) {
  return (
    <>
      <Notice notice={notice} />
      {changes.length === 0 ? (
        <p className="text-ink-muted">{NO_LINK_CHANGES_LABEL}</p>
      ) : (
        <ol aria-label="Link changes" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
          {changes.map((change, index) => (
            // A change from a record the person cannot see has no id. The list only grows at its end, so the place is stable.
            <LinkChangeItem key={change.id ?? `${index}:${change.createdAt}`} change={change} />
          ))}
        </ol>
      )}
      {nextCursor === null ? null : (
        <div>
          <Button variant="secondary" disabled={busy} aria-busy={busy} onClick={() => onLoadMore(nextCursor)}>
            Load more link changes
          </Button>
        </div>
      )}
    </>
  )
}

function LinkChangeItem({ change }: { readonly change: LinkChange }) {
  const { provenance } = change

  return (
    <li className="flex flex-col gap-1 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-semibold text-ink">{linkChangeActionLabel(change.action)}</span>
        <span className="text-ink">{change.label}</span>
        {'deleted' in change.far ? <span className="text-ink-muted">{DELETED_FAR_END_LABEL}</span> : <FarEnd far={change.far} />}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-ink-muted">{formatTime(change.createdAt)}</span>
        {provenance === null ? null : (
          <>
            <span className="text-ink">{actorLabel(provenance.actor)}</span>
            <span className="text-ink-muted">via {surfaceLabel(provenance.surface)}</span>
          </>
        )}
      </div>
      {provenance === null ? <p className="text-ink-muted">{HIDDEN_LINK_PROVENANCE_LABEL}</p> : null}
      {provenance === null || provenance.summary === null ? null : <p className="text-ink">{provenance.summary}</p>}
      {provenance === null || provenance.sources.length === 0 ? null : <Sources sources={provenance.sources} />}
    </li>
  )
}

/** A revision's sources. A web address opens in a new tab; a file path or a ticket id shows as text. */
function Sources({ sources }: { readonly sources: readonly string[] }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-ink-muted">Sources</span>
      <ul aria-label="Sources" className="flex flex-col gap-0.5">
        {sources.map((source, index) => (
          <li key={`${index}:${source}`} className="break-all">
            {isLinkSource(source) ? (
              <a className="text-accent underline underline-offset-2" href={source} target="_blank" rel="noopener noreferrer">
                {source}
              </a>
            ) : (
              <span className="text-ink">{source}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
