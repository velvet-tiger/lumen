import { useState } from 'react'
import type { FormEvent } from 'react'
import { useNavigate } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { Dialog, DialogContent, DialogFooter } from '../components/ui/dialog.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { FieldInput } from './FieldInputs.tsx'
import type { FieldProblems } from './FieldInputs.tsx'
import { fieldsFromValues, valuesFromFields } from './fieldControls.ts'
import type { FieldValues } from './fieldControls.ts'
import { FieldValue } from './FieldValue.tsx'
import { Markdown } from './Markdown.tsx'
import { createRecord, fetchRecord, updateRecord } from './recordApi.ts'
import type { LumenRecord, OwnerCandidate, RecordDraft, RecordIssue, WriteResult } from './recordApi.ts'
import { classificationLabel, formatTime, statusLabel } from './recordLabels.ts'
import { recordRefusalMessage } from './recordMessages.ts'
import { recordPath } from './recordSections.ts'
import type { LoadedType } from './useRecordType.ts'
import { canWriteIn, ownerName, useOwnerCandidates, useRecordType } from './useRecordType.ts'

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
 * nothing is overwritten: the newer version is shown, and the person chooses
 * to load it or keep editing.
 */
export function RecordEditPage({ workspace, section, typeName, recordId }: EditProps) {
  const type = useRecordType(typeName)
  const candidates = useOwnerCandidates()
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

    return <RecordForm workspace={workspace} section={section} type={type.value} candidates={candidates.value} base={existing} />
  })()

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-semibold text-ink outline-none">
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
}

function formFrom(type: LoadedType, record: LumenRecord | null): FormState {
  return {
    title: record?.title ?? '',
    status: record?.status ?? type.described.type.statuses[0] ?? '',
    ownerId: record?.ownerId ?? '',
    reviewBy: record?.reviewBy ?? '',
    classification: record?.classification ?? '',
    body: record?.body ?? '',
    values: valuesFromFields(type.controls, record?.fields ?? {}),
  }
}

/** What a save sends. On create, an empty review date is left out, so the type's interval sets it. */
function draftFrom(type: LoadedType, form: FormState, creating: boolean): RecordDraft {
  const reviewBy = form.reviewBy === '' ? null : form.reviewBy

  return {
    title: form.title,
    status: form.status,
    ownerId: form.ownerId === '' ? null : form.ownerId,
    ...(creating && reviewBy === null ? {} : { reviewBy }),
    ...(type.described.type.hasClassification ? { classification: form.classification === '' ? null : form.classification } : {}),
    body: form.body,
    fields: fieldsFromValues(type.controls, form.values),
  }
}

/** The server's issues about typed fields, keyed by the path under `fields`. Others go in the notice. */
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

interface FormProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly base: LumenRecord | null
}

function RecordForm({ workspace, section, type, candidates, base: initialBase }: FormProps) {
  const navigate = useNavigate()
  const [base, setBase] = useState(initialBase)
  const [form, setForm] = useState(() => formFrom(type, initialBase))
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const [issues, setIssues] = useState<readonly RecordIssue[]>([])
  const [conflict, setConflict] = useState<LumenRecord | null>(null)
  const [unsavedBody, setUnsavedBody] = useState<string | null>(null)
  const { statuses, hasClassification, ownerRequired, reviewIntervalMonths } = type.described.type
  const blocked = type.controls.some((control) => control.kind === 'unsupported')
  const creating = base === null
  const set = (changes: Partial<FormState>): void => setForm((previous) => ({ ...previous, ...changes }))

  const finish = (result: WriteResult): void => {
    switch (result.kind) {
      case 'saved':
        navigate(recordPath(workspace.slug, section.slug, result.record.id))
        return
      case 'stale':
        setConflict(result.current)
        return
      case 'refused':
        setIssues(result.issues)
        setNotice({ tone: 'error', text: recordRefusalMessage(result.error) })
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
      const draft = draftFrom(type, form, creating)
      finish(base === null ? await createRecord(workspace.slug, type.described.type.name, draft) : await updateRecord(workspace.slug, base.id, base.revision, draft))
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: `Lumen could not save: ${messageOf(error)}` })
    } finally {
      setSaving(false)
    }
  }

  const loadNewer = (newer: LumenRecord): void => {
    // Their own text stays on screen to copy back in; the form now edits the newer version.
    setUnsavedBody(form.body === newer.body ? null : form.body)
    setBase(newer)
    setForm(formFrom(type, newer))
    setConflict(null)
    setNotice({ tone: 'success', text: 'Loaded the newer version. Make your changes again, then save.' })
  }

  const problems = fieldProblems(issues)

  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => void save(event)} noValidate>
      <Notice notice={notice} />

      <Label>
        Title
        <Input required value={form.title} maxLength={200} onChange={(event) => set({ title: event.target.value })} />
      </Label>

      <div className="grid gap-4 sm:grid-cols-2">
        <Label>
          Status
          <Select value={form.status} onChange={(event) => set({ status: event.target.value })}>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </Select>
        </Label>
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
        <Label>
          Review by (optional)
          <Input type="date" value={form.reviewBy} onChange={(event) => set({ reviewBy: event.target.value })} />
          {creating ? <span className="text-sm font-normal text-ink-muted">Leave empty to review in {reviewIntervalMonths} months.</span> : null}
        </Label>
        {hasClassification ? (
          <Label>
            Classification
            <Select value={form.classification} onChange={(event) => set({ classification: event.target.value })}>
              <option value="">Choose…</option>
              {type.described.classifications.map((classification) => (
                <option key={classification} value={classification}>
                  {classificationLabel(classification)}
                </option>
              ))}
            </Select>
          </Label>
        ) : null}
      </div>

      {type.controls.map((control) => (
        <FieldInput
          key={control.key}
          control={control}
          value={form.values[control.key]}
          problems={problems}
          onChange={(value) => set({ values: { ...form.values, [control.key]: value } })}
        />
      ))}

      <BodyEditor body={form.body} tab={tab} onTab={setTab} onChange={(next) => set({ body: next })} />

      {unsavedBody === null ? null : (
        <Label>
          Your unsaved text, to copy back in
          <textarea className={TEXTAREA_CLASS} readOnly value={unsavedBody} />
        </Label>
      )}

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

      <ConflictDialog type={type} candidates={candidates} newer={conflict} onLoad={loadNewer} onKeepEditing={() => setConflict(null)} />
    </form>
  )
}

/**
 * The markdown body, with a preview. Pasting images is not built.
 * TODO(LIT-24): paste-to-upload images once attachments exist.
 */
function BodyEditor({
  body,
  tab,
  onTab,
  onChange,
}: {
  readonly body: string
  readonly tab: 'write' | 'preview'
  readonly onTab: (tab: 'write' | 'preview') => void
  readonly onChange: (body: string) => void
}) {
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
        <textarea aria-labelledby="body-label" className={TEXTAREA_CLASS} value={body} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <div role="tabpanel" aria-label="Preview" className="min-h-64 rounded-md border border-border p-3">
          {body.trim() === '' ? <p className="text-ink-muted">Nothing to preview.</p> : <Markdown source={body} />}
        </div>
      )}
      <span className="text-sm text-ink-muted">Markdown. Pasting images is not built yet.</span>
    </div>
  )
}

/** Shown when someone else saved first. Nothing of the person's has been saved, and nothing is overwritten. */
function ConflictDialog({
  type,
  candidates,
  newer,
  onLoad,
  onKeepEditing,
}: {
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly newer: LumenRecord | null
  readonly onLoad: (newer: LumenRecord) => void
  readonly onKeepEditing: () => void
}) {
  return (
    <Dialog open={newer !== null} onOpenChange={(open) => (open ? undefined : onKeepEditing())}>
      {newer === null ? null : (
        <DialogContent
          title="Someone else saved this record first"
          description={`Nothing of yours was saved. The newer version was saved ${formatTime(newer.updatedAt)}, as revision ${newer.revision}.`}
        >
          {/* TODO(LIT-21): name who saved it, from the revision history. */}
          <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto text-sm">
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
              {type.controls.map((control) => (
                <div key={control.key}>
                  <dt className="font-medium text-ink-muted">{control.label}</dt>
                  <dd>
                    <FieldValue control={control} value={Object.hasOwn(newer.fields, control.key) ? newer.fields[control.key] : undefined} />
                  </dd>
                </div>
              ))}
            </dl>
            <section aria-label="Newer body" className="rounded-md border border-border p-3">
              {newer.body.trim() === '' ? <p className="text-ink-muted">No body.</p> : <Markdown source={newer.body} />}
            </section>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onKeepEditing}>
              Keep editing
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
