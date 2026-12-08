import { lazy, Suspense, useId, useState } from 'react'
import type { ClipboardEvent, DragEvent, FormEvent, ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import { messageOf } from '../api/request.ts'
import { createTag } from '../api/tagApi.ts'
import type { Tag } from '../api/tagApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Notice } from '../components/Notice.tsx'
import { PARENT_QUERY_PARAMETER } from '../handbook/handbookPaths.ts'
import { ParentPicker } from '../handbook/ParentPicker.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { Dialog, DialogContent, DialogFooter } from '../components/ui/dialog.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { attachmentPath, fetchAttachments, sendAttachmentChange, uploadAttachment } from './attachmentApi.ts'
import { formatBytes, imageMarkdown, insertText, isPastableImage } from './attachmentMarkdown.ts'
import { FieldInput } from './FieldInputs.tsx'
import type { FieldProblems } from './FieldInputs.tsx'
import { contractingEntityName, fieldsFromValues, formFieldPath, itemsOf, rowsOf, sentRowIndexes, valuesFromFields } from './fieldControls.ts'
import type { ControlValue, FieldControl, FieldValues } from './fieldControls.ts'
import { FieldValue } from './FieldValue.tsx'
import { Markdown } from './Markdown.tsx'
import { actorLabel, surfaceLabel } from './historyLabels.ts'
import { createRecord, fetchRecord, fetchRevisions, updateRecord } from './recordApi.ts'
import type { LumenRecord, OwnerCandidate, RecordDraft, RecordIssue, RecordLayout, WriteResult } from './recordApi.ts'
import { classificationLabel, editorOnlyStatusLabel, formatTime, statusLabel } from './recordLabels.ts'
import { fieldKeyOf } from './recordLayout.ts'
import { RecordLayoutView } from './RecordLayoutView.tsx'
import type { LayoutDecoration } from './RecordLayoutView.tsx'
import { attachmentRefusalMessage, recordRefusalMessage, tagRefusalMessage } from './recordMessages.ts'
import { PAGE_TYPE_NAME, recordPath } from './recordSections.ts'
import type { LoadedType } from './useRecordType.ts'
import { canWriteIn, ownerName, useOwnerCandidates, useRecordType, useWorkspaceTags } from './useRecordType.ts'

/**
 * The Arrange layout editor (VEL-649): in development only, and never in
 * tests. A build replaces `import.meta.env.DEV` with false, so the editor is
 * left out of it entirely. The editor is temporary, and nothing else uses it.
 */
const LayoutArranger = import.meta.env.DEV && import.meta.env.MODE !== 'test' ? lazy(() => import('./layoutEditor/LayoutArranger.tsx')) : null

interface EditProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly typeName: string
  /** Null to create a record. */
  readonly recordId: string | null
}

const TEXTAREA_CLASS =
  'min-h-64 w-full rounded-md border border-input bg-surface px-3 py-2 font-mono text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * Creates or edits a record of any type. The form comes from the type: its
 * statuses, whether it needs an owner and a classification, and the JSON
 * Schema of its fields.
 *
 * A save names the revision it was based on. If someone else saved first,
 * nothing is overwritten: the newer version is shown, with who saved it, and
 * the person chooses to load it or keep editing.
 *
 * A save may say what it changes and cite its sources, for the revision it
 * makes (ADR-0013). Both are optional here.
 */
export function RecordEditPage({ workspace, section, typeName, recordId }: EditProps) {
  const type = useRecordType(typeName)
  const candidates = useOwnerCandidates()
  const tags = useWorkspaceTags(workspace.slug)
  const record = useApiRead(
    (signal) => (recordId === null ? Promise.resolve({ kind: 'ok', status: 200, value: null } as const) : fetchRecord(workspace.slug, recordId, signal)),
    `${workspace.slug}:${recordId ?? 'new'}`,
  )
  const heading = recordId === null ? `New in ${section.label}` : `Edit in ${section.label}`

  const body = (() => {
    if (!canWriteIn(workspace)) {
      return <p className="text-ink-muted">You can read records in {workspace.name}, but only its editors and owners can change them.</p>
    }

    if (type.kind !== 'loaded') {
      return <ReadStatus state={type} what="this kind of record" />
    }

    if (candidates.kind !== 'loaded') {
      return <ReadStatus state={candidates} what="the people who can own records" />
    }

    if (tags.kind !== 'loaded') {
      return <ReadStatus state={tags} what="the tags" />
    }

    if (record.state.kind !== 'loaded') {
      return <ReadStatus state={record.state} what="the record" />
    }

    const existing = record.state.value

    if (existing !== null && existing.type !== typeName) {
      return <ReadStatus state={{ kind: 'refused', status: 404, error: 'not_found' }} what="the record" />
    }

    if (existing?.archivedAt != null) {
      return <p className="text-ink-muted">This record is archived. Restore it before changing it.</p>
    }

    return <RecordForm workspace={workspace} section={section} type={type.value} candidates={candidates.value} tags={tags.value} base={existing} />
  })()

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        {heading}
      </h1>
      {body}
    </div>
  )
}

/** What the form holds. Empty strings stand for "none". */
interface FormState {
  readonly title: string
  readonly status: string
  readonly ownerId: string
  readonly reviewBy: string
  readonly classification: string
  readonly body: string
  readonly values: FieldValues
  readonly tagIds: readonly string[]
  /** A new page's parent; empty for the top. Not used for any other type, nor on edit. */
  readonly parentId: string
  /** What this save changes. Empty for none. */
  readonly summary: string
  /** One source per line. Blank lines are left out. */
  readonly sources: string
}

function formFrom(type: LoadedType, record: LumenRecord | null, parentId = ''): FormState {
  return {
    title: record?.title ?? '',
    status: record?.status ?? type.described.type.statuses[0] ?? '',
    ownerId: record?.ownerId ?? '',
    reviewBy: record?.reviewBy ?? '',
    classification: record?.classification ?? type.described.type.fixedClassification ?? '',
    body: record?.body ?? '',
    values: valuesFromFields(type.controls, record?.fields ?? {}),
    tagIds: record?.tags.map((tag) => tag.id) ?? [],
    parentId,
    summary: '',
    sources: '',
  }
}

/** The sources a form holds, one per line, without blank lines. Pure. */
/**
 * The months a new record is reviewed in when its review date is left empty:
 * the type's own field, such as a Control's "Review every", when it holds a
 * whole number of at least one, or else the type's interval. The server
 * applies the same rule. Pure.
 */
function reviewMonthsFor(type: LoadedType, values: FieldValues): number {
  const { reviewIntervalField, reviewIntervalMonths } = type.described.type
  const value = reviewIntervalField === null ? undefined : values[reviewIntervalField]

  return typeof value === 'string' && /^[1-9]\d*$/u.test(value.trim()) ? Number(value.trim()) : reviewIntervalMonths
}

function sourcesFrom(text: string): readonly string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** True when a create of this type places the record in the handbook tree. */
function placesInTree(type: LoadedType, base: LumenRecord | null): boolean {
  return base === null && type.described.type.name === PAGE_TYPE_NAME
}

/** True when both hold the same ids, in any order. */
function sameIds(first: readonly string[], second: readonly string[]): boolean {
  return first.length === second.length && first.every((id) => second.includes(id))
}

/**
 * What a save sends. On create, an empty review date is left out, so the
 * type's interval sets it. Tags go only when they differ from `base`'s, so a
 * save that leaves them alone never touches them.
 */
function draftFrom(type: LoadedType, form: FormState, base: LumenRecord | null): RecordDraft {
  const creating = base === null
  const reviewBy = form.reviewBy === '' ? null : form.reviewBy
  const tagsChanged = !sameIds(form.tagIds, base?.tags.map((tag) => tag.id) ?? [])
  const summary = form.summary.trim()
  const sources = sourcesFrom(form.sources)

  return {
    title: form.title,
    status: form.status,
    ownerId: form.ownerId === '' ? null : form.ownerId,
    ...(creating && reviewBy === null ? {} : { reviewBy }),
    ...(type.described.type.hasClassification ? { classification: form.classification === '' ? null : form.classification } : {}),
    body: form.body,
    fields: fieldsFromValues(type.controls, form.values),
    ...(tagsChanged ? { tagIds: form.tagIds } : {}),
    ...(placesInTree(type, base) ? { parentId: form.parentId === '' ? null : form.parentId } : {}),
    ...(summary === '' ? {} : { summary }),
    ...(sources.length === 0 ? {} : { sources }),
  }
}

/** The server's issues about typed fields, keyed by the path under `fields`. */
function fieldProblems(issues: readonly RecordIssue[]): FieldProblems {
  const problems: Record<string, string[]> = {}

  for (const issue of issues) {
    if (issue.path.startsWith('fields.')) {
      const key = issue.path.slice('fields.'.length)
      problems[key] = [...(problems[key] ?? []), issue.message]
    }
  }

  return problems
}

/** Envelope paths shown under their own input. Every other issue not under `fields.` goes in the notice. */
const INPUT_PATHS: ReadonlySet<string> = new Set(['title', 'body', 'summary', 'sources'])

/** The messages for one envelope input, such as `title`. */
function messagesFor(issues: readonly RecordIssue[], path: string): readonly string[] {
  return issues.filter((issue) => issue.path === path).map((issue) => issue.message)
}

/**
 * Every path under `fields` an input shows problems for: each field, and
 * each cell of each row the form has. Matches what FieldInputs looks up.
 */
function shownFieldPaths(controls: readonly FieldControl[], values: FieldValues): ReadonlySet<string> {
  const paths = new Set<string>()

  for (const control of controls) {
    if (control.kind === 'unsupported') {
      continue
    }

    paths.add(control.key)
    const value = values[control.key]

    if (control.kind === 'rows') {
      rowsOf(value).forEach((_row, index) => control.columns.forEach((column) => paths.add(`${control.key}.${index}.${column.key}`)))
    }

    if (control.kind === 'list' || control.kind === 'contractingEntities') {
      itemsOf(value).forEach((_item, index) => paths.add(`${control.key}.${index}`))
    }
  }

  return paths
}

/**
 * Issues no input shows, for the notice: the fields as a whole being too
 * large, a whole row, or a field the form has no input for. None is dropped.
 */
function otherIssues(issues: readonly RecordIssue[], shown: ReadonlySet<string>): readonly RecordIssue[] {
  return issues.filter((issue) =>
    issue.path.startsWith('fields.') ? !shown.has(issue.path.slice('fields.'.length)) : !INPUT_PATHS.has(issue.path),
  )
}

/**
 * The server's issues with paths moved to the form's rows. A save leaves
 * out empty rows, so the server's row 0 can be the form's row 1.
 */
function onFormRows(issues: readonly RecordIssue[], rowIndexes: Readonly<Record<string, readonly number[]>>): readonly RecordIssue[] {
  return issues.map((issue) =>
    issue.path.startsWith('fields.') ? { ...issue, path: `fields.${formFieldPath(issue.path.slice('fields.'.length), rowIndexes)}` } : issue,
  )
}

/** One value the person changed and has not saved, as text to copy. */
interface UnsavedChange {
  readonly label: string
  readonly value: string
}

function controlValueText(control: FieldControl, value: ControlValue | undefined): string {
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }

  if (control.kind === 'contractingEntity' && typeof value === 'string') {
    return contractingEntityName(control.entities, value)
  }

  if (typeof value === 'string') {
    return value
  }

  if (control.kind === 'list') {
    return itemsOf(value).join('\n')
  }

  if (control.kind === 'contractingEntities') {
    return itemsOf(value)
      .map((key) => contractingEntityName(control.entities, key))
      .join('\n')
  }

  if (control.kind !== 'rows') {
    return ''
  }

  return rowsOf(value)
    .map((row) => control.columns.map((column) => String(row[column.key] ?? '')).join(' '))
    .join('\n')
}

/**
 * Every value in `form` that differs from `started`, the version the person
 * began editing, except the body, which is kept whole. Pure.
 */
function unsavedChanges(
  type: LoadedType,
  candidates: readonly OwnerCandidate[],
  tagNames: (ids: readonly string[]) => string,
  started: FormState,
  form: FormState,
): readonly UnsavedChange[] {
  const owner = (id: string): string => (id === '' ? 'None' : (ownerName(candidates, id) ?? 'None'))
  const envelope: readonly (readonly [string, string, string])[] = [
    ['Title', started.title, form.title],
    ['Status', statusLabel(started.status), statusLabel(form.status)],
    ['Owner', owner(started.ownerId), owner(form.ownerId)],
    ['Tags', tagNames(started.tagIds), tagNames(form.tagIds)],
    ['Review by', started.reviewBy, form.reviewBy],
    ['Classification', started.classification, form.classification],
  ]
  const fields = type.controls.map(
    (control) => [control.label, controlValueText(control, started.values[control.key]), controlValueText(control, form.values[control.key])] as const,
  )

  return [...envelope, ...fields].filter(([, before, after]) => before !== after).map(([label, , after]) => ({ label, value: after === '' ? '(empty)' : after }))
}

/** What the person had typed when they loaded a newer version: shown read-only so nothing is lost. */
interface KeptWork {
  readonly body: string | null
  readonly changes: readonly UnsavedChange[]
}

interface FormProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  /** The workspace's tags, archived ones included. */
  readonly tags: readonly Tag[]
  readonly base: LumenRecord | null
}

/**
 * The tags a form may show: the workspace's current ones, and any the record
 * has, archived ones included. An archived tag stays on the record until the
 * person takes it off, and cannot be put back while archived.
 */
function tagOptions(tags: readonly Tag[], base: LumenRecord | null): readonly { readonly id: string; readonly name: string; readonly archived: boolean }[] {
  const onRecord = base?.tags ?? []
  const listed = tags.filter((tag) => !tag.archived || onRecord.some((kept) => kept.id === tag.id))
  // A tag the record has that the list does not hold: shown from the record, so a save cannot drop it by accident.
  const missing = onRecord.filter((kept) => !tags.some((tag) => tag.id === kept.id))

  return [...listed.map((tag) => ({ id: tag.id, name: tag.name, archived: tag.archived })), ...missing]
}

function RecordForm({ workspace, section, type, candidates, tags, base: initialBase }: FormProps) {
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const [base, setBase] = useState(initialBase)
  const [form, setForm] = useState(() => formFrom(type, initialBase, search.get(PARENT_QUERY_PARAMETER) ?? ''))
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const [issues, setIssues] = useState<readonly RecordIssue[]>([])
  const [conflict, setConflict] = useState<LumenRecord | null>(null)
  const [kept, setKept] = useState<KeptWork | null>(null)
  const { statuses, ownerRequired, editorOnlyStatuses, bodyRequired } = type.described.type
  const blocked = type.controls.some((control) => control.kind === 'unsupported')
  const creating = base === null
  const set = (changes: Partial<FormState>): void => setForm((previous) => ({ ...previous, ...changes }))
  const tagNames = (ids: readonly string[]): string =>
    ids.length === 0 ? 'None' : ids.map((id) => tags.find((tag) => tag.id === id)?.name ?? base?.tags.find((tag) => tag.id === id)?.name ?? id).join(', ')

  const finish = (result: WriteResult, rowIndexes: Readonly<Record<string, readonly number[]>>, sentValues: FieldValues): void => {
    switch (result.kind) {
      case 'saved':
        navigate(recordPath(workspace.slug, section.slug, result.record.id))
        return
      case 'stale':
        setConflict(result.current)
        return
      case 'refused': {
        const placed = onFormRows(result.issues, rowIndexes)
        // A field issue in the notice names its path, as nothing on screen sits next to it.
        const others = otherIssues(placed, shownFieldPaths(type.controls, sentValues)).map((issue) =>
          issue.path.startsWith('fields.') ? `${issue.path.slice('fields.'.length)}: ${issue.message}` : issue.message,
        )

        setIssues(placed)
        setNotice({ tone: 'error', text: [recordRefusalMessage(result.error), ...others].join(' ') })
      }
    }
  }

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    if (blocked || saving) {
      return
    }

    setSaving(true)
    setNotice(null)
    setIssues([])

    try {
      const draft = draftFrom(type, form, base)
      const rowIndexes = sentRowIndexes(type.controls, form.values)
      const result = base === null ? await createRecord(workspace.slug, type.described.type.name, draft) : await updateRecord(workspace.slug, base.id, base.revision, draft)

      finish(result, rowIndexes, form.values)
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: `Lumen could not save: ${messageOf(error)}` })
    } finally {
      setSaving(false)
    }
  }

  const loadNewer = (newer: LumenRecord): void => {
    // Everything they typed stays on screen to copy back in; the form now edits the newer version.
    setKept({ body: form.body === newer.body ? null : form.body, changes: unsavedChanges(type, candidates, tagNames, formFrom(type, base), form) })
    setBase(newer)
    // The summary and sources describe the person's change, which they are about to make again.
    setForm({ ...formFrom(type, newer), summary: form.summary, sources: form.sources })
    setConflict(null)
    setNotice({ tone: 'success', text: 'Loaded the newer version. Make your changes again, then save.' })
  }

  const problems = fieldProblems(issues)
  const options = tagOptions(tags, base)

  const renderItem = (id: string): ReactNode | null => {
    switch (id) {
      case 'status':
        return (
          <Label>
            Status
            <Select value={form.status} onChange={(event) => set({ status: event.target.value })}>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {editorOnlyStatuses.includes(status) ? editorOnlyStatusLabel(status) : statusLabel(status)}
                </option>
              ))}
            </Select>
          </Label>
        )
      case 'owner':
        return (
          <Label>
            {ownerRequired ? 'Owner' : 'Owner (optional)'}
            <Select value={form.ownerId} onChange={(event) => set({ ownerId: event.target.value })}>
              <option value="">{ownerRequired ? 'Choose…' : 'No owner'}</option>
              {/* An owner the person cannot read still shows, so saving does not change it by accident. */}
              {form.ownerId !== '' && !candidates.some((candidate) => candidate.id === form.ownerId) ? (
                <option value={form.ownerId}>{ownerName(candidates, form.ownerId)}</option>
              ) : null}
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title} ({candidate.workspace.name})
                </option>
              ))}
            </Select>
          </Label>
        )
      case 'reviewBy':
        return (
          <Label>
            Review by (optional)
            <Input type="date" value={form.reviewBy} onChange={(event) => set({ reviewBy: event.target.value })} />
            {creating ? <span className="text-sm font-normal text-ink-muted">Leave empty to review in {reviewMonthsFor(type, form.values)} months.</span> : null}
          </Label>
        )
      case 'classification':
        return <ClassificationInput type={type} value={form.classification} onChange={(classification) => set({ classification })} />
      case 'tags':
        return <TagPicker workspaceSlug={workspace.slug} options={options} selected={form.tagIds} onChange={(tagIds) => set({ tagIds })} />
      case 'body':
        return (
          <BodyEditor
            body={form.body}
            required={bodyRequired}
            tab={tab}
            onTab={setTab}
            onChange={(next) => set({ body: next })}
            onInsert={(insert) => setForm((previous) => ({ ...previous, body: insert(previous.body) }))}
            images={
              !type.described.type.acceptsAttachments
                ? { kind: 'none' }
                : base === null
                  ? { kind: 'after_save' }
                  : { kind: 'record', target: { workspaceSlug: workspace.slug, recordId: base.id } }
            }
            problems={messagesFor(issues, 'body')}
          />
        )
    }

    // `updated` and the record page's panels have nothing to change here.
    const key = fieldKeyOf(id)
    const control = key === null ? undefined : type.controls.find((candidate) => candidate.key === key)

    return control === undefined ? null : (
      <FieldInput
        control={control}
        value={form.values[control.key]}
        problems={problems}
        // A Person cannot be their own manager, so the record being edited is not offered.
        candidates={base === null ? candidates : candidates.filter((candidate) => candidate.id !== base.id)}
        onChange={(value) => set({ values: { ...form.values, [control.key]: value } })}
      />
    )
  }

  const view = (layout: RecordLayout, decoration: LayoutDecoration | null) => (
    <RecordLayoutView
      layout={layout}
      renderItem={renderItem}
      groupOf={(id) => (ENVELOPE_INPUTS.has(id) ? 'envelope' : null)}
      // Short envelope inputs sit two to a row in a one-column section, as they always have.
      renderGroup={(_group, drawn, columns) => <div className={columns === 1 ? 'grid gap-4 sm:grid-cols-2' : 'grid gap-4'}>{drawn}</div>}
      decoration={decoration}
    />
  )

  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => void save(event)} noValidate>
      <Notice notice={notice} />

      <div className="flex flex-col gap-1">
        <Label>
          Title
          <Input
            required
            value={form.title}
            maxLength={200}
            onChange={(event) => set({ title: event.target.value })}
            {...(messagesFor(issues, 'title').length === 0 ? {} : { 'aria-invalid': true, 'aria-describedby': 'problem-title' })}
          />
        </Label>
        <InputProblems id="problem-title" messages={messagesFor(issues, 'title')} />
      </div>

      {placesInTree(type, base) ? <ParentPicker workspaceSlug={workspace.slug} value={form.parentId} onChange={(parentId) => set({ parentId })} /> : null}

      {LayoutArranger === null ? (
        view(type.described.type.layout, null)
      ) : (
        <Suspense fallback={<p className="text-ink-muted">Loading the layout editor…</p>}>
          <LayoutArranger typeName={type.described.type.name} served={type.described.type.layout} controls={type.controls} draw={view} />
        </Suspense>
      )}

      <ChangeNotes summary={form.summary} sources={form.sources} issues={issues} onChange={set} />

      {kept === null ? null : <KeptWorkPanel kept={kept} />}

      <div className="flex gap-3">
        <Button type="submit" disabled={saving || blocked} aria-busy={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() =>
            navigate(base === null ? `/w/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(section.slug)}` : recordPath(workspace.slug, section.slug, base.id))
          }
        >
          Cancel
        </Button>
      </div>

      <ConflictDialog workspaceSlug={workspace.slug} type={type} candidates={candidates} newer={conflict} onLoad={loadNewer} onClose={() => setConflict(null)} />
    </form>
  )
}

/** The envelope's short inputs, which the form groups two to a row. */
const ENVELOPE_INPUTS: ReadonlySet<string> = new Set(['status', 'owner', 'reviewBy', 'classification'])

/** The classification: fixed for the type, or chosen from the scale. Nothing for a type without one. */
function ClassificationInput({ type, value, onChange }: { readonly type: LoadedType; readonly value: string; readonly onChange: (classification: string) => void }) {
  const { hasClassification, fixedClassification } = type.described.type

  if (fixedClassification !== null) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink">Classification</span>
        <span className="text-ink">{classificationLabel(fixedClassification)}</span>
        <span className="text-ink-muted">Every record of this kind has this classification.</span>
      </div>
    )
  }

  return hasClassification ? (
    <Label>
      Classification
      <Select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose…</option>
        {type.described.classifications.map((classification) => (
          <option key={classification} value={classification}>
            {classificationLabel(classification)}
          </option>
        ))}
      </Select>
    </Label>
  ) : null
}

/** The change summary and sources for the revision a save makes. Issues show under the input they are about, whatever the source's index. */
function ChangeNotes({
  summary,
  sources,
  issues,
  onChange,
}: {
  readonly summary: string
  readonly sources: string
  readonly issues: readonly RecordIssue[]
  readonly onChange: (changes: Partial<FormState>) => void
}) {
  const summaryProblems = messagesFor(issues, 'summary')
  const sourceProblems = issues.filter((issue) => issue.path === 'sources' || issue.path.startsWith('sources.')).map((issue) => issue.message)

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm font-medium text-ink">About this change (optional)</legend>
      <div className="flex flex-col gap-1">
        <Label>
          Summary
          <Input
            value={summary}
            maxLength={500}
            onChange={(event) => onChange({ summary: event.target.value })}
            {...(summaryProblems.length === 0 ? {} : { 'aria-invalid': true, 'aria-describedby': 'problem-summary' })}
          />
        </Label>
        <span className="text-sm text-ink-muted">What this change does, in a sentence. It shows in the history.</span>
        <InputProblems id="problem-summary" messages={summaryProblems} />
      </div>
      <div className="flex flex-col gap-1">
        <Label>
          Sources
          <textarea
            className={`${TEXTAREA_CLASS} min-h-20`}
            value={sources}
            onChange={(event) => onChange({ sources: event.target.value })}
            {...(sourceProblems.length === 0 ? {} : { 'aria-invalid': true, 'aria-describedby': 'problem-sources' })}
          />
        </Label>
        <span className="text-sm text-ink-muted">One per line: web addresses, file paths or ticket ids. At most 20.</span>
        <InputProblems id="problem-sources" messages={sourceProblems} />
      </div>
    </fieldset>
  )
}

/** A tag the picker can show. Archived ones stay only while the record still has them. */
type TagChoice = { readonly id: string; readonly name: string; readonly archived: boolean }

/** One row of the suggestion list: an existing tag, or a name to add to the workspace. */
type TagRow = { readonly kind: 'existing'; readonly tag: TagChoice } | { readonly kind: 'add'; readonly name: string }

/** The longest tag name the server takes. */
const TAG_NAME_MAX_LENGTH = 80

/**
 * Suggestions for what is typed: current tags not already chosen whose name
 * contains it, then a row to add the name when no tag already has it.
 */
function tagRows(known: readonly TagChoice[], selected: readonly string[], query: string): readonly TagRow[] {
  const needle = query.trim().toLocaleLowerCase()
  const existing = known.filter(
    (tag) => !tag.archived && !selected.includes(tag.id) && (needle === '' || tag.name.toLocaleLowerCase().includes(needle)),
  )
  const taken = needle !== '' && known.some((tag) => tag.name.toLocaleLowerCase() === needle)

  return [...existing.map((tag) => ({ kind: 'existing' as const, tag })), ...(needle !== '' && !taken ? [{ kind: 'add' as const, name: query.trim() }] : [])]
}

function tagRowLabel(row: TagRow): string {
  return row.kind === 'existing' ? row.tag.name : `Add ${row.name}`
}

/**
 * The record's tags. Typing offers the workspace's current tags. A name none
 * of them has is added to the workspace, then chosen. An archived tag the
 * record already has stays until it is removed, and is not offered again.
 */
function TagPicker({
  workspaceSlug,
  options,
  selected,
  onChange,
}: {
  readonly workspaceSlug: string
  readonly options: readonly TagChoice[]
  readonly selected: readonly string[]
  readonly onChange: (tagIds: readonly string[]) => void
}) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [created, setCreated] = useState<readonly TagChoice[]>([])
  const [adding, setAdding] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const known = [...options, ...created.filter((tag) => !options.some((option) => option.id === tag.id))]
  const chosen = selected.flatMap((id) => {
    const tag = known.find((option) => option.id === id)

    return tag === undefined ? [] : [tag]
  })
  const rows = tagRows(known, selected, query)
  const shown = open && rows.length > 0
  const current = shown ? Math.min(active, rows.length - 1) : 0

  const chooseExisting = (tag: TagChoice): void => {
    if (!selected.includes(tag.id)) {
      onChange([...selected, tag.id])
    }

    setQuery('')
    setProblem(null)
    setActive(0)
  }

  const addName = async (name: string): Promise<void> => {
    setAdding(true)
    setProblem(null)

    try {
      const result = await createTag(workspaceSlug, name)

      if (result.kind === 'refused') {
        setProblem(tagRefusalMessage(result.error))
        return
      }

      setCreated((previous) => [...previous, { id: result.value.id, name: result.value.name, archived: result.value.archived }])
      onChange([...selected, result.value.id])
      setQuery('')
      setActive(0)
    } catch (error: unknown) {
      setProblem(messageOf(error))
    } finally {
      setAdding(false)
    }
  }

  const pick = (row: TagRow): void => {
    if (row.kind === 'existing') {
      chooseExisting(row.tag)
      return
    }

    if (!adding) {
      void addName(row.name)
    }
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium text-ink">Tags (optional)</legend>
      {chosen.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2">
          {chosen.map((tag) => (
            <li key={tag.id} className="inline-flex items-center gap-1 rounded-full bg-neutral-soft px-2 py-1 text-xs text-neutral-ink">
              {tag.archived ? `${tag.name} (archived)` : tag.name}
              <button
                type="button"
                className="rounded-full px-1 text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={`Remove ${tag.name}`}
                onClick={() => onChange(selected.filter((id) => id !== tag.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="relative">
        <Input
          role="combobox"
          aria-label="Tags"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown ? `${listId}-${current}` : undefined}
          placeholder="Find or add a tag"
          autoComplete="off"
          maxLength={TAG_NAME_MAX_LENGTH}
          disabled={adding}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
            setActive(0)
            setProblem(null)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()

              if (!shown || rows.length === 0) {
                setOpen(true)
                setActive(0)
                return
              }

              const step = event.key === 'ArrowDown' ? 1 : -1
              setActive((current + step + rows.length) % rows.length)
              return
            }

            if (event.key === 'Escape') {
              setOpen(false)
              return
            }

            if (event.key === 'Enter' && shown) {
              event.preventDefault()
              const row = rows[current]

              if (row !== undefined) {
                pick(row)
              }

              return
            }

            if (event.key === 'Backspace' && query === '' && selected.length > 0) {
              const last = selected.at(-1)

              if (last !== undefined) {
                onChange(selected.filter((id) => id !== last))
              }
            }
          }}
        />
        {shown ? (
          <ul id={listId} role="listbox" aria-label="Tags" className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-surface py-1 shadow-lg">
            {rows.map((row, index) => (
              <li
                key={row.kind === 'existing' ? row.tag.id : `add:${row.name}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === current}
                className={`cursor-pointer px-3 py-2 text-sm ${index === current ? 'bg-accent-soft' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(row)}
                onMouseEnter={() => setActive(index)}
              >
                {tagRowLabel(row)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {problem === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
    </fieldset>
  )
}

/** The saved record a pasted or dropped image is attached to. */
interface AttachTarget {
  readonly workspaceSlug: string
  readonly recordId: string
}

/**
 * What pasting an image into the body does: upload it to the saved record,
 * say to save first, or nothing, for a type that takes no attachments.
 */
type BodyImages = { readonly kind: 'record'; readonly target: AttachTarget } | { readonly kind: 'after_save' } | { readonly kind: 'none' }

/** What the body editor says about images: nothing, an upload under way, or why one failed. */
type ImageStatus = { readonly kind: 'idle' } | { readonly kind: 'uploading'; readonly count: number } | { readonly kind: 'failed'; readonly message: string }

/** Said when an image is pasted into a record that is not saved yet: it has nowhere to be stored. */
const SAVE_BEFORE_IMAGES = 'Save the record first. Then edit it to paste or drop images into the body.'

const NO_LIMIT_READ = { kind: 'ok', status: 200, value: null } as const

/**
 * The markdown body, with a preview. On a saved record whose type takes
 * attachments, pasting or dropping a PNG, JPEG, GIF or WebP image uploads it
 * (VEL-530) and puts `![name](path)` where the cursor was. The text is
 * read-only until the upload ends, so that place cannot move. A record being
 * created has nowhere to store an image yet, so the editor says to save first.
 */
function BodyEditor({
  body,
  required,
  tab,
  onTab,
  onChange,
  onInsert,
  images,
  problems,
}: {
  readonly body: string
  /** The type needs a body, so an empty one is refused. */
  readonly required: boolean
  readonly tab: 'write' | 'preview'
  readonly onTab: (tab: 'write' | 'preview') => void
  readonly onChange: (body: string) => void
  /** Changes the body as it is when an upload finishes. */
  readonly onInsert: (insert: (body: string) => string) => void
  readonly images: BodyImages
  readonly problems: readonly string[]
}) {
  const [imageStatus, setImageStatus] = useState<ImageStatus>({ kind: 'idle' })
  const target = images.kind === 'record' ? images.target : null
  // The size limit, so an image too large is refused before it is sent.
  const limitRead = useApiRead(
    (signal) => (target === null ? Promise.resolve(NO_LIMIT_READ) : fetchAttachments(target.workspaceSlug, target.recordId, signal)),
    target === null ? 'no-attachments' : `${target.workspaceSlug}:${target.recordId}:attachments`,
  ).state
  const maxBytes = limitRead.kind === 'loaded' && limitRead.value !== null ? limitRead.value.maxBytes : null
  const uploading = imageStatus.kind === 'uploading'

  const attachImages = async (into: AttachTarget, files: readonly File[], start: number, end: number): Promise<void> => {
    const limit = maxBytes === null ? null : formatBytes(maxBytes)
    const tooLarge = maxBytes === null ? undefined : files.find((file) => file.size > maxBytes)

    if (tooLarge !== undefined) {
      setImageStatus({ kind: 'failed', message: `${tooLarge.name}: ${attachmentRefusalMessage('too_large', limit)}` })
      return
    }

    setImageStatus({ kind: 'uploading', count: files.length })
    const inserted: string[] = []
    let failure: string | null = null

    // One at a time, in order, so the images land in the order they were pasted.
    for (const file of files) {
      const outcome = await sendAttachmentChange(() => uploadAttachment(into.workspaceSlug, into.recordId, file), limit)

      if (outcome.kind === 'failed') {
        failure = `${file.name}: ${outcome.message}`
        break
      }

      inserted.push(imageMarkdown(outcome.value.fileName, attachmentPath(into.workspaceSlug, into.recordId, outcome.value.id)))
    }

    // The text was read-only throughout, so the selection still points where the paste was.
    if (inserted.length > 0) {
      onInsert((current) => insertText(current, start, end, inserted.join('\n')).text)
    }

    setImageStatus(failure === null ? { kind: 'idle' } : { kind: 'failed', message: failure })
  }

  const takeImages = (files: FileList, textarea: HTMLTextAreaElement, event: { preventDefault: () => void }): void => {
    const pasted = [...files].filter(isPastableImage)

    // Anything else, such as text or a PDF, is left to the browser. PDFs go in the Attachments panel.
    if (pasted.length === 0 || images.kind === 'none') {
      return
    }

    event.preventDefault()

    if (uploading) {
      return
    }

    if (images.kind === 'after_save') {
      setImageStatus({ kind: 'failed', message: SAVE_BEFORE_IMAGES })
      return
    }

    void attachImages(images.target, pasted, textarea.selectionStart, textarea.selectionEnd)
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => takeImages(event.clipboardData.files, event.currentTarget, event)
  const onDrop = (event: DragEvent<HTMLTextAreaElement>): void => takeImages(event.dataTransfer.files, event.currentTarget, event)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span id="body-label" className="text-sm font-medium text-ink">
          Body
        </span>
        <div role="tablist" aria-label="Body" className="flex gap-1">
          {(['write', 'preview'] as const).map((name) => (
            <Button
              key={name}
              type="button"
              role="tab"
              size="sm"
              variant={tab === name ? 'secondary' : 'ghost'}
              aria-selected={tab === name}
              onClick={() => onTab(name)}
            >
              {name === 'write' ? 'Write' : 'Preview'}
            </Button>
          ))}
        </div>
      </div>
      {tab === 'write' ? (
        <textarea
          aria-labelledby="body-label"
          aria-required={required}
          className={TEXTAREA_CLASS}
          value={body}
          readOnly={uploading}
          aria-busy={uploading}
          onChange={(event) => onChange(event.target.value)}
          onPaste={onPaste}
          onDrop={onDrop}
          {...(problems.length === 0 ? {} : { 'aria-invalid': true, 'aria-describedby': 'problem-body' })}
        />
      ) : (
        <div role="tabpanel" aria-label="Preview" className="min-h-64 rounded-md border border-border p-3">
          {body.trim() === '' ? <p className="text-ink-muted">Nothing to preview.</p> : <Markdown source={body} shown={target} />}
        </div>
      )}
      <InputProblems id="problem-body" messages={problems} />
      {imageStatus.kind === 'uploading' ? (
        <span role="status" className="text-sm text-ink-muted">
          {imageStatus.count === 1 ? 'Uploading the image…' : `Uploading ${imageStatus.count} images…`}
        </span>
      ) : null}
      {imageStatus.kind === 'failed' ? (
        <span role="alert" className="text-sm text-danger">
          {imageStatus.message}
        </span>
      ) : null}
      <span className="text-sm text-ink-muted">
        {required ? 'Required. ' : ''}Markdown.{' '}
        {images.kind === 'after_save'
          ? 'You can paste or drop images once the record is saved.'
          : images.kind === 'record'
            ? 'Paste or drop a PNG, JPEG, GIF or WebP image to attach it here.'
            : ''}
      </span>
    </div>
  )
}

function InputProblems({ id, messages }: { readonly id: string; readonly messages: readonly string[] }) {
  return messages.length === 0 ? null : (
    <span id={id} className="text-sm text-danger">
      {messages.join(' ')}
    </span>
  )
}

/** What the person had typed before loading a newer version, read-only, to copy back in. */
function KeptWorkPanel({ kept }: { readonly kept: KeptWork }) {
  return (
    <section aria-label="Your unsaved changes" className="flex flex-col gap-3 rounded-md border border-warning bg-warning-soft p-3">
      <p className="text-sm text-ink">These are the changes you had not saved. Copy back in what you still want, then save.</p>
      {kept.changes.length === 0 ? null : (
        <dl className="flex flex-col gap-2 text-sm">
          {kept.changes.map((change) => (
            <div key={change.label}>
              <dt className="font-medium text-ink-muted">{change.label}</dt>
              <dd className="whitespace-pre-wrap text-ink">{change.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {kept.body === null ? null : (
        <Label>
          Your unsaved text, to copy back in
          <textarea className={TEXTAREA_CLASS} readOnly value={kept.body} />
        </Label>
      )}
    </section>
  )
}

/**
 * Shown when someone else saved first. Nothing of the person's has been
 * saved, and nothing is overwritten. Saving needs the newer version loaded:
 * closing leaves the form as it was, and a save from it is refused again.
 */
function ConflictDialog({
  workspaceSlug,
  type,
  candidates,
  newer,
  onLoad,
  onClose,
}: {
  readonly workspaceSlug: string
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly newer: LumenRecord | null
  readonly onLoad: (newer: LumenRecord) => void
  readonly onClose: () => void
}) {
  return (
    <Dialog open={newer !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {newer === null ? null : (
        <DialogContent
          title="Someone else saved this record first"
          description={`Nothing of yours was saved. The newer version was saved ${formatTime(newer.updatedAt)}, as revision ${newer.revision}. To save, load the newer version. Your unsaved changes will stay on screen to copy back in.`}
        >
          <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto text-sm">
            <SavedBy workspaceSlug={workspaceSlug} newer={newer} />
            <dl className="flex flex-col gap-2">
              <div>
                <dt className="font-medium text-ink-muted">Title</dt>
                <dd>{newer.title}</dd>
              </div>
              <div>
                <dt className="font-medium text-ink-muted">Status</dt>
                <dd>{statusLabel(newer.status)}</dd>
              </div>
              <div>
                <dt className="font-medium text-ink-muted">Owner</dt>
                <dd>{ownerName(candidates, newer.ownerId) ?? 'None'}</dd>
              </div>
              <div>
                <dt className="font-medium text-ink-muted">Tags</dt>
                <dd>{newer.tags.length === 0 ? 'None' : newer.tags.map((tag) => tag.name).join(', ')}</dd>
              </div>
              {type.controls.map((control) => (
                <div key={control.key}>
                  <dt className="font-medium text-ink-muted">{control.label}</dt>
                  <dd>
                    <FieldValue control={control} value={Object.hasOwn(newer.fields, control.key) ? newer.fields[control.key] : undefined} candidates={candidates} />
                  </dd>
                </div>
              ))}
            </dl>
            <section aria-label="Newer body" className="rounded-md border border-border p-3">
              {newer.body.trim() === '' ? <p className="text-ink-muted">No body.</p> : <Markdown source={newer.body} shown={{ workspaceSlug, recordId: newer.id }} />}
            </section>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button type="button" onClick={() => onLoad(newer)}>
              Load the newer version
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

/**
 * Who saved the newer version, from the record's newest revision. Says
 * nothing when the history cannot be read, or has moved on again: the rest
 * of the notice still holds.
 */
function SavedBy({ workspaceSlug, newer }: { readonly workspaceSlug: string; readonly newer: LumenRecord }) {
  const { state } = useApiRead(
    (signal) => fetchRevisions(workspaceSlug, newer.id, { cursor: null, limit: 1 }, signal),
    `${workspaceSlug}:${newer.id}:saved-by:${newer.revision}`,
  )
  const [latest] = state.kind === 'loaded' ? state.value.revisions : []

  if (latest?.revision !== newer.revision) {
    return null
  }

  return (
    <p className="text-ink">
      Saved by {actorLabel(latest.actor)} via {surfaceLabel(latest.surface)}.
    </p>
  )
}
