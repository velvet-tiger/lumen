import { useMemo } from 'react'
import type { ReactNode } from 'react'

import type { ApiResult } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { bodyLineDiff } from './bodyDiff.ts'
import type { FieldControl } from './fieldControls.ts'
import { humanise } from './fieldControls.ts'
import { FieldValue } from './FieldValue.tsx'
import { REMOVED_CONTENT_COMPARE_NOTE } from './historyLabels.ts'
import { fetchRevision } from './recordApi.ts'
import type { OwnerCandidate, Revision } from './recordApi.ts'
import { classificationLabel, formatCalendarDate, statusLabel } from './recordLabels.ts'

interface CompareProps {
  readonly workspaceSlug: string
  readonly recordId: string
  /** The two revisions, in either order. The older is shown first. */
  readonly revisions: readonly [number, number]
  readonly controls: readonly FieldControl[]
  readonly candidates: readonly OwnerCandidate[]
}

/** Both revisions, read together: either refusal answers for the pair. */
async function fetchPair(workspaceSlug: string, recordId: string, pair: readonly [number, number], signal: AbortSignal): Promise<ApiResult<readonly [Revision, Revision]>> {
  const [older, newer] = await Promise.all(pair.map((revision) => fetchRevision(workspaceSlug, recordId, revision, signal)))

  if (older === undefined || newer === undefined) {
    throw new Error('Comparing needs two revisions')
  }

  if (older.kind === 'refused') {
    return older
  }

  if (newer.kind === 'refused') {
    return newer
  }

  return { kind: 'ok', status: 200, value: [older.value, newer.value] }
}

/**
 * Two revisions side by side: each envelope value and typed field that
 * differs, then the body as a line diff. Read-only. Fields are shown as they
 * were stored, so a field the type has since dropped still shows, by name.
 */
export function RevisionCompare({ workspaceSlug, recordId, revisions, controls, candidates }: CompareProps) {
  const pair = [Math.min(...revisions), Math.max(...revisions)] as const
  const read = useApiRead((signal) => fetchPair(workspaceSlug, recordId, pair, signal), `${workspaceSlug}:${recordId}:compare:${pair[0]}:${pair[1]}`)

  return (
    <section aria-label={`Changes from revision ${pair[0]} to revision ${pair[1]}`} className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <h3 className="font-semibold text-ink">
        Revision {pair[0]} compared with revision {pair[1]}
      </h3>
      {read.state.kind === 'loaded' ? (
        <>
          {read.state.value.some((revision) => revision.redactedAt !== null) ? <p className="text-sm text-ink-muted">{REMOVED_CONTENT_COMPARE_NOTE}</p> : null}
          <Comparison older={read.state.value[0]} newer={read.state.value[1]} controls={controls} candidates={candidates} />
        </>
      ) : (
        <ReadStatus state={read.state} what="the revisions" />
      )}
    </section>
  )
}

/** One value that differs between the two revisions. */
interface ChangedValue {
  readonly label: string
  readonly before: ReactNode
  readonly after: ReactNode
}

function ownerText(revision: Revision): string {
  if (revision.owner === null) {
    return 'None'
  }

  return revision.owner.name ?? 'A person who is no longer current'
}

function externalRefKey(ref: Revision['externalRefs'][number]): string {
  return `${ref.provider}:${ref.objectType}:${ref.externalId}`
}

function externalRefsText(revision: Revision): string {
  return revision.externalRefs.length === 0 ? 'None' : revision.externalRefs.map((ref) => ref.displayName).join(', ')
}

/** The envelope values that differ. Compared as stored, shown as words. Pure. */
function changedEnvelope(older: Revision, newer: Revision): readonly ChangedValue[] {
  const values: readonly (readonly [string, unknown, unknown, (revision: Revision) => string])[] = [
    ['Title', older.title, newer.title, (revision) => revision.title],
    ['Short name', older.slug, newer.slug, (revision) => revision.slug],
    ['Status', older.status, newer.status, (revision) => statusLabel(revision.status)],
    ['Owner', older.owner?.id ?? null, newer.owner?.id ?? null, ownerText],
    ['Tags', older.tags.map((tag) => tag.id), newer.tags.map((tag) => tag.id), (revision) => (revision.tags.length === 0 ? 'None' : revision.tags.map((tag) => tag.name).join(', '))],
    ['External references', older.externalRefs.map(externalRefKey), newer.externalRefs.map(externalRefKey), externalRefsText],
    ['Review by', older.reviewBy, newer.reviewBy, (revision) => (revision.reviewBy === null ? 'None' : formatCalendarDate(revision.reviewBy))],
    ['Classification', older.classification, newer.classification, (revision) => (revision.classification === null ? 'None' : classificationLabel(revision.classification))],
    ['Archived', older.archived, newer.archived, (revision) => (revision.archived ? 'Yes' : 'No')],
  ]

  return values
    .filter(([, before, after]) => JSON.stringify(before) !== JSON.stringify(after))
    .map(([label, , , show]) => ({ label, before: show(older), after: show(newer) }))
}

function storedValue(revision: Revision, key: string): unknown {
  return Object.hasOwn(revision.fields, key) ? revision.fields[key] : undefined
}

/** The typed fields that differ: those the type shows, then any the type no longer has, by name. Pure. */
function changedFields(older: Revision, newer: Revision, controls: readonly FieldControl[], candidates: readonly OwnerCandidate[]): readonly ChangedValue[] {
  const known = new Set(controls.map((control) => control.key))
  const others = [...new Set([...Object.keys(older.fields), ...Object.keys(newer.fields)])].filter((key) => !known.has(key)).sort()
  const differs = (key: string) => JSON.stringify(storedValue(older, key)) !== JSON.stringify(storedValue(newer, key))
  const shown = controls
    .filter((control) => differs(control.key))
    .map((control) => ({
      label: control.label,
      before: <FieldValue control={control} value={storedValue(older, control.key)} candidates={candidates} />,
      after: <FieldValue control={control} value={storedValue(newer, control.key)} candidates={candidates} />,
    }))
  const raw = (value: unknown) => (value === undefined ? 'None' : JSON.stringify(value))

  return [...shown, ...others.filter(differs).map((key) => ({ label: humanise(key), before: raw(storedValue(older, key)), after: raw(storedValue(newer, key)) }))]
}

function Comparison({
  older,
  newer,
  controls,
  candidates,
}: {
  readonly older: Revision
  readonly newer: Revision
  readonly controls: readonly FieldControl[]
  readonly candidates: readonly OwnerCandidate[]
}) {
  const changed = [...changedEnvelope(older, newer), ...changedFields(older, newer, controls, candidates)]
  const bodyChanged = older.body !== newer.body

  if (changed.length === 0 && !bodyChanged) {
    return <p className="text-sm text-ink-muted">These revisions have the same content.</p>
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {changed.length === 0 ? null : (
        <table className="w-full text-left">
          <thead>
            <tr className="text-ink-muted">
              <th scope="col" className="py-1 pr-3 font-medium">
                Value
              </th>
              <th scope="col" className="py-1 pr-3 font-medium">
                Revision {older.revision}
              </th>
              <th scope="col" className="py-1 font-medium">
                Revision {newer.revision}
              </th>
            </tr>
          </thead>
          <tbody>
            {changed.map((value) => (
              <tr key={value.label} className="border-t border-border align-top">
                <th scope="row" className="py-1 pr-3 font-medium text-ink-muted">
                  {value.label}
                </th>
                <td className="py-1 pr-3 text-ink">{value.before}</td>
                <td className="py-1 text-ink">{value.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bodyChanged ? <BodyDiff before={older.body} after={newer.body} /> : <p className="text-ink-muted">The body is the same.</p>}
    </div>
  )
}

/** The body's lines, each marked as removed, added or kept. Removed lines are struck through, added ones underlined, so the change reads without colour. */
function BodyDiff({ before, after }: { readonly before: string; readonly after: string }) {
  // A diff of two long bodies is the costliest thing on the page, so it runs again only when they change.
  const parts = useMemo(() => bodyLineDiff(before, after), [before, after])

  if (parts === null) {
    return (
      <div className="flex flex-col gap-1">
        <span className="font-medium text-ink-muted">Body</span>
        <p className="text-ink-muted">The body changed too much to show line by line.</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-ink-muted">Body</span>
      <pre aria-label="Body changes" className="max-h-96 overflow-auto rounded-md border border-border bg-surface-sunken p-3 font-mono text-xs whitespace-pre-wrap">
        {parts.map((part, index) =>
          part.removed ? (
            <del key={index} className="bg-danger-soft text-danger">
              {part.value}
            </del>
          ) : part.added ? (
            <ins key={index} className="bg-success-soft text-success">
              {part.value}
            </ins>
          ) : (
            <span key={index} className="text-ink">
              {part.value}
            </span>
          ),
        )}
      </pre>
    </div>
  )
}
