import { useId, useState } from 'react'
import { Link } from 'react-router'

import type { Tag } from '../api/tagApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { messageOf } from '../api/request.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { filterableControls, humanise } from './fieldControls.ts'
import type { FieldControl, ScalarControl } from './fieldControls.ts'
import { FieldValue } from './FieldValue.tsx'
import { clearListPreferences, defaultListPreferences, loadListPreferences, saveListPreferences, supportedPreferences } from './listPreferences.ts'
import type { ListPreferences } from './listPreferences.ts'
import { fieldSortKey, listRecords, sortsFor } from './recordApi.ts'
import type { ExternalRefBadge, ListedRecord, OwnerCandidate, RecordListQuery, RecordSort } from './recordApi.ts'
import { formatCalendarDate, formatTime, HIDDEN_STATUS_FILTERED_HINT, hiddenStatusesNotice, showHiddenLabel, statusLabel } from './recordLabels.ts'
import { recordRefusalMessage } from './recordMessages.ts'
import { newRecordPath, recordPath } from './recordSections.ts'
import type { LoadedType } from './useRecordType.ts'
import { canWriteIn, ownerName, useOwnerCandidates, useRecordType, useWorkspaceTags } from './useRecordType.ts'

/** How each built-in sort reads in the picker. */
const BUILT_IN_SORT_LABELS: Readonly<Record<string, string>> = {
  updated: 'Recently updated',
  title: 'Title, A to Z',
  review_by: 'Review date, soonest first',
}

/** How a sort reads in the picker. A field sort is named by the field's label. */
function sortLabel(sort: RecordSort, controls: readonly FieldControl[]): string {
  const key = fieldSortKey(sort)

  if (key === null) {
    return BUILT_IN_SORT_LABELS[sort] ?? humanise(sort)
  }

  const label = controls.find((control) => control.key === key)?.label ?? humanise(key)

  return `${label}, soonest first`
}

/** The controls of the type's list columns, in the type's order. A column the form cannot show is left out. */
function columnControls(type: LoadedType): readonly FieldControl[] {
  return type.described.type.listColumns.flatMap((key) => type.controls.filter((control) => control.key === key && control.kind !== 'unsupported'))
}

const ANY = ''

const HIDDEN_HINT_ID = 'record-list-hidden-hint'

/**
 * A section's list of records, for any type. Filters, sort and the archived
 * toggle come from the type: its statuses, and its text, choice and yes/no
 * fields, with the owner and one of the workspace's tags. A person can save
 * their choice as this browser's default for the type.
 */
export function RecordListPage({ workspace, section, typeName }: { readonly workspace: Workspace; readonly section: Section; readonly typeName: string }) {
  const type = useRecordType(typeName)
  const candidates = useOwnerCandidates(workspace.slug)
  const tags = useWorkspaceTags(workspace.slug)

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Focusable from script only: the shell moves focus here after navigation. */}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          {section.label} in {workspace.name}
        </h1>
        {canWriteIn(workspace) ? (
          <Link className={buttonVariants()} to={newRecordPath(workspace.slug, section.slug)}>
            New
          </Link>
        ) : null}
      </div>
      {type.kind !== 'loaded' ? (
        <ReadStatus state={type} what="this kind of record" />
      ) : candidates.kind !== 'loaded' ? (
        <ReadStatus state={candidates} what="the people who can own records" />
      ) : tags.kind !== 'loaded' ? (
        <ReadStatus state={tags} what="the tags" />
      ) : (
        <RecordList
          key={`${workspace.slug}:${typeName}`}
          workspace={workspace}
          section={section}
          type={type.value}
          candidates={candidates.value}
          tags={tags.value}
        />
      )}
    </div>
  )
}

interface ListProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  /** Archived ones included: records keep them, so the list can still filter on them. */
  readonly tags: readonly Tag[]
}

/** Pages loaded after the first, for the query they were loaded for. */
interface MorePages {
  readonly key: string
  readonly records: readonly ListedRecord[]
  readonly nextCursor: string | null
}

function RecordList({ workspace, section, type, candidates, tags }: ListProps) {
  const typeName = type.described.type.name
  const typeDefaults = defaultListPreferences(type.described.type.defaultSort)
  const [preferences, setPreferences] = useState<ListPreferences>(() =>
    supportedPreferences(loadListPreferences(typeName, typeDefaults), {
      statuses: type.described.type.statuses,
      ownerIds: candidates.map((candidate) => candidate.id),
      tagIds: tags.map((tag) => tag.id),
      filterable: filterableControls(type.controls),
      sorts: sortsFor(type.described.type),
      defaultSort: type.described.type.defaultSort,
      hidesStatuses: type.described.type.hiddenStatuses.length > 0,
    }),
  )
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const [resets, setResets] = useState(0)
  const [more, setMore] = useState<MorePages | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const query: RecordListQuery = { type: typeName, ...preferences, cursor: null }
  const key = `${workspace.slug}:${JSON.stringify(query)}`
  const first = useApiRead((signal) => listRecords(workspace.slug, query, signal), key)
  const extra = more?.key === key ? more : null

  const loadMore = async (cursor: string): Promise<void> => {
    setLoadingMore(true)

    try {
      const result = await listRecords(workspace.slug, { ...query, cursor })

      if (result.kind === 'refused') {
        setNotice({ tone: 'error', text: recordRefusalMessage(result.error) })
        return
      }

      setMore({ key, records: [...(extra?.records ?? []), ...result.value.records], nextCursor: result.value.nextCursor })
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: `Could not load more records: ${messageOf(error)}` })
    } finally {
      setLoadingMore(false)
    }
  }

  const records = first.state.kind === 'loaded' ? [...first.state.value.records, ...(extra?.records ?? [])] : []
  // The list leaves the type's hidden statuses out only with the toggle off and no status chosen.
  const hidesRecords = type.described.type.hiddenStatuses.length > 0 && !preferences.includeHidden && preferences.status === null
  const nextCursor = extra === null ? (first.state.kind === 'loaded' ? first.state.value.nextCursor : null) : extra.nextCursor

  return (
    <>
      <ListControls
        type={type}
        candidates={candidates}
        tags={tags}
        preferences={preferences}
        onChange={(next) => {
          setNotice(null)
          setPreferences(next)
        }}
        onSave={() =>
          setNotice(
            saveListPreferences(typeName, preferences)
              ? { tone: 'success', text: 'Saved as your default for this list, in this browser.' }
              : { tone: 'error', text: 'This browser would not save your default.' },
          )
        }
        resets={resets}
        onReset={() => {
          clearListPreferences(typeName)
          setPreferences(typeDefaults)
          setResets((count) => count + 1)
          setNotice({ tone: 'success', text: 'Back to Lumen’s default for this list.' })
        }}
      />
      <Notice notice={notice} />
      {first.state.kind === 'refused' ? (
        <p role="alert" className="text-danger">
          Could not load the records: {recordRefusalMessage(first.state.error)} If you saved a default for this list, Reset may help.
        </p>
      ) : first.state.kind !== 'loaded' ? (
        <ReadStatus state={first.state} what="the records" />
      ) : records.length === 0 ? (
        <p className="text-ink-muted">
          No records match.
          {hidesRecords ? ` ${hiddenStatusesNotice(type.described.type.hiddenStatuses)}` : null}
        </p>
      ) : (
        <RecordTable
          workspace={workspace}
          section={section}
          records={records}
          candidates={candidates}
          columns={columnControls(type)}
          // A record may hold some its type no longer declares (VEL-763).
          showsExternalRefs={type.described.type.externalRefs.length > 0 || records.some((record) => (record.externalRefs ?? []).length > 0)}
        />
      )}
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

function RecordTable({
  workspace,
  section,
  records,
  candidates,
  columns,
  showsExternalRefs,
}: {
  readonly workspace: Workspace
  readonly section: Section
  readonly records: readonly ListedRecord[]
  readonly candidates: readonly OwnerCandidate[]
  /** The type's own columns, shown after the owner. */
  readonly columns: readonly FieldControl[]
  /** The type takes external references, so each row shows its own. */
  readonly showsExternalRefs: boolean
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Title</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Owner</TableHead>
          {columns.map((control) => (
            <TableHead key={control.key}>{control.label}</TableHead>
          ))}
          {showsExternalRefs ? <TableHead>External references</TableHead> : null}
          <TableHead>Tags</TableHead>
          <TableHead>Review by</TableHead>
          <TableHead>Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.map((record) => (
          <TableRow key={record.id}>
            <TableCell>
              <Link className="font-medium text-accent underline-offset-2 hover:underline" to={recordPath(workspace.slug, section.slug, record.id)}>
                {record.title}
              </Link>{' '}
              {record.archivedAt === null ? null : <Badge tone="warning">Archived</Badge>}
            </TableCell>
            <TableCell>
              <Badge>{statusLabel(record.status)}</Badge>
            </TableCell>
            <TableCell className="text-ink-muted">{ownerName(candidates, record.ownerId) ?? 'None'}</TableCell>
            {columns.map((control) => (
              <TableCell key={control.key} className="text-ink-muted">
                <FieldValue control={control} value={Object.hasOwn(record.fields, control.key) ? record.fields[control.key] : undefined} candidates={candidates} />
              </TableCell>
            ))}
            {showsExternalRefs ? (
              <TableCell className="text-ink-muted">
                <ExternalRefNames refs={record.externalRefs ?? []} />
              </TableCell>
            ) : null}
            <TableCell className="text-ink-muted">{record.tags.length === 0 ? 'None' : record.tags.map((tag) => tag.name).join(', ')}</TableCell>
            <TableCell className="text-ink-muted">{record.reviewBy === null ? 'None' : formatCalendarDate(record.reviewBy)}</TableCell>
            <TableCell className="text-ink-muted">{formatTime(record.updatedAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** A row's external references by name, from the stored snapshot. One the outside system no longer has says so. */
function ExternalRefNames({ refs }: { readonly refs: readonly ExternalRefBadge[] }) {
  if (refs.length === 0) {
    return <>None</>
  }

  return (
    <ul className="flex flex-col gap-0.5">
      {/* Two items can share a name, and a row's list never reorders, so the place keys it. */}
      {refs.map((ref, index) => (
        <li key={`${index}:${ref.provider}:${ref.objectType}`}>
          {ref.displayName}
          {ref.gone ? (
            <>
              {' '}
              <Badge tone="warning">Gone</Badge>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

interface ControlsProps {
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly tags: readonly Tag[]
  readonly preferences: ListPreferences
  readonly onChange: (next: ListPreferences) => void
  readonly onSave: () => void
  readonly onReset: () => void
  /** How many times the person has reset the list. A new count replaces every filter's typed text. */
  readonly resets: number
}

/** How many choices differ from the type's own list: no filters, in its default order. */
function activeListFilters(preferences: ListPreferences, defaultSort: RecordSort): number {
  const fields = Object.values(preferences.fields).filter((value) => value !== '').length

  return (
    (preferences.status === null ? 0 : 1) +
    (preferences.ownerId === null ? 0 : 1) +
    (preferences.tagId === null ? 0 : 1) +
    fields +
    (preferences.sort === defaultSort ? 0 : 1) +
    (preferences.includeArchived ? 1 : 0) +
    (preferences.includeHidden ? 1 : 0)
  )
}

/** The filters, sort and archived toggle. Each change reads the list again. They stay closed until asked for. */
function ListControls({ type, candidates, tags, preferences, onChange, onSave, onReset, resets }: ControlsProps) {
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const { statuses, hiddenStatuses } = type.described.type
  const sorts = sortsFor(type.described.type)
  const active = activeListFilters(preferences, type.described.type.defaultSort)
  // A status filter on a hidden status shows those records whatever the toggle says.
  const filteringHidden = preferences.status !== null && hiddenStatuses.includes(preferences.status)

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button type="button" variant="secondary" size="sm" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((current) => !current)}>
          {active === 0 ? 'Filter' : `Filter (${active})`}
        </Button>
      </div>
      {open ? (
    <form
      id={panelId}
      aria-label="Filter and sort"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Label>
          Status
          <Select
            value={preferences.status ?? ANY}
            onChange={(event) => onChange({ ...preferences, status: event.target.value === ANY ? null : event.target.value })}
          >
            <option value={ANY}>Any status</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          Owner
          <Select
            value={preferences.ownerId ?? ANY}
            onChange={(event) => onChange({ ...preferences, ownerId: event.target.value === ANY ? null : event.target.value })}
          >
            <option value={ANY}>Anyone</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.title}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          Tag
          <Select value={preferences.tagId ?? ANY} onChange={(event) => onChange({ ...preferences, tagId: event.target.value === ANY ? null : event.target.value })}>
            <option value={ANY}>Any tag</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.archived ? `${tag.name} (archived)` : tag.name}
              </option>
            ))}
          </Select>
        </Label>
        {filterableControls(type.controls).map((control) => (
          <FieldFilter
            // A reset starts each filter afresh, clearing typed text. Typing and Enter keep the same input, and focus.
            key={`${control.key}:${resets}`}
            control={control}
            value={Object.hasOwn(preferences.fields, control.key) ? (preferences.fields[control.key] ?? null) : null}
            onChange={(value) => {
              const { [control.key]: _removed, ...others } = preferences.fields

              onChange({ ...preferences, fields: value === null ? others : { ...others, [control.key]: value } })
            }}
          />
        ))}
        <Label>
          Sort
          <Select
            value={preferences.sort}
            onChange={(event) => onChange({ ...preferences, sort: sorts.find((sort) => sort === event.target.value) ?? type.described.type.defaultSort })}
          >
            {sorts.map((sort) => (
              <option key={sort} value={sort}>
                {sortLabel(sort, type.controls)}
              </option>
            ))}
          </Select>
        </Label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={preferences.includeArchived}
            onChange={(event) => onChange({ ...preferences, includeArchived: event.target.checked })}
          />
          Show archived
        </label>
        {hiddenStatuses.length === 0 ? null : (
          <span className="flex items-center gap-2 text-sm">
            <label className="flex items-center gap-2 text-ink">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={preferences.includeHidden}
                disabled={filteringHidden}
                aria-describedby={filteringHidden ? HIDDEN_HINT_ID : undefined}
                onChange={(event) => onChange({ ...preferences, includeHidden: event.target.checked })}
              />
              {showHiddenLabel(hiddenStatuses)}
            </label>
            {filteringHidden ? (
              <span id={HIDDEN_HINT_ID} className="text-ink-muted">
                {HIDDEN_STATUS_FILTERED_HINT}
              </span>
            ) : null}
          </span>
        )}
        <Button type="button" variant="secondary" size="sm" onClick={onSave}>
          Save as my default
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          Reset
        </Button>
      </div>
    </form>
      ) : null}
    </div>
  )
}

/**
 * A filter on one typed field. A choice or yes/no field gets a picker; a
 * text field matches its whole value exactly, so it waits for the person to
 * finish typing.
 */
function FieldFilter({ control, value, onChange }: { readonly control: ScalarControl; readonly value: string | null; readonly onChange: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? '')

  if (control.kind === 'select' || control.kind === 'boolean') {
    const options = control.kind === 'select' ? control.options.map((option) => [option, humanise(option)] as const) : ([['true', 'Yes'], ['false', 'No']] as const)

    return (
      <Label>
        {control.label}
        <Select value={value ?? ANY} onChange={(event) => onChange(event.target.value === ANY ? null : event.target.value)}>
          <option value={ANY}>Any</option>
          {options.map(([option, label]) => (
            <option key={option} value={option}>
              {label}
            </option>
          ))}
        </Select>
      </Label>
    )
  }

  const apply = (): void => onChange(draft.trim() === '' ? null : draft)

  return (
    <Label>
      {control.label} is exactly
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            apply()
          }
        }}
      />
    </Label>
  )
}
