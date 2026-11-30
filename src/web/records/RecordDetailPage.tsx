import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { PageBreadcrumb } from '../handbook/PageBreadcrumb.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { FieldValue } from './FieldValue.tsx'
import { Markdown } from './Markdown.tsx'
import { FarEnd, LinksPanel } from './LinksPanel.tsx'
import { fetchRecord, fetchRecordLinks, moveRecord } from './recordApi.ts'
import type { LumenRecord, OwnerCandidate, RecordLinks, RecordTag } from './recordApi.ts'
import { classificationLabel, formatCalendarDate, formatTime, HIDDEN_OWNER_LABEL, statusLabel } from './recordLabels.ts'
import { recordRefusalMessage } from './recordMessages.ts'
import { PersonOwnedPanel } from './PersonOwnedPanel.tsx'
import { editRecordPath, PAGE_TYPE_NAME, PERSON_TYPE_NAME } from './recordSections.ts'
import type { LoadedType } from './useRecordType.ts'
import { canWriteIn, useOwnerCandidates, useRecordType } from './useRecordType.ts'

interface DetailProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly typeName: string
  readonly recordId: string
}

/**
 * One record of any type: the markdown body in the middle, its fields on the
 * side, and links and history below. The owner reads from the owner
 * candidates, or from the record's owner link when the candidates leave the
 * owner out, as they do an archived Person. Editors and owners can edit, archive
 * and restore it; viewers see no controls that change it.
 */
export function RecordDetailPage({ workspace, section, typeName, recordId }: DetailProps) {
  const type = useRecordType(typeName)
  const candidates = useOwnerCandidates()
  const record = useApiRead((signal) => fetchRecord(workspace.slug, recordId, signal), `${workspace.slug}:${recordId}`)

  if (record.state.kind !== 'loaded') {
    return (
      <div className="mx-auto max-w-5xl">
        <h1 tabIndex={-1} className="text-2xl font-semibold text-ink outline-none">
          {section.label}
        </h1>
        <div className="mt-4">
          <ReadStatus state={record.state} what="the record" />
        </div>
      </div>
    )
  }

  // A record of another type has no screen in this section: the same answer as a missing one.
  if (record.state.value.type !== typeName) {
    return <ReadStatus state={{ kind: 'refused', status: 404, error: 'not_found' }} what="the record" />
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      {type.kind !== 'loaded' ? (
        <ReadStatus state={type} what="this kind of record" />
      ) : candidates.kind !== 'loaded' ? (
        <ReadStatus state={candidates} what="the people who can own records" />
      ) : (
        <RecordDetail
          workspace={workspace}
          section={section}
          type={type.value}
          candidates={candidates.value}
          record={record.state.value}
          onChanged={record.reload}
        />
      )}
    </div>
  )
}

function RecordDetail({
  workspace,
  section,
  type,
  candidates,
  record,
  onChanged,
}: {
  readonly workspace: Workspace
  readonly section: Section
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly record: LumenRecord
  readonly onChanged: () => void
}) {
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const archived = record.archivedAt !== null
  const writable = canWriteIn(workspace)
  // Keyed on the revision too, so an archive or restore reads the links again.
  const links = useApiRead((signal) => fetchRecordLinks(workspace.slug, record.id, signal), `${workspace.slug}:${record.id}:links:${record.revision}`)

  const move = async (to: 'archive' | 'restore'): Promise<void> => {
    try {
      const result = await moveRecord(workspace.slug, record.id, record.revision, to)

      if (result.kind === 'saved') {
        setNotice({ tone: 'success', text: to === 'archive' ? `Archived ${record.title}.` : `Restored ${record.title}.` })
      } else {
        setNotice({ tone: 'error', text: result.kind === 'stale' ? `${recordRefusalMessage('stale')} The newer version is shown now.` : recordRefusalMessage(result.error) })
      }
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: messageOf(error) })
      return
    }

    onChanged()
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <Link className="text-sm text-ink-muted hover:underline" to={`/w/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(section.slug)}`}>
            {section.label}
          </Link>
          {record.type === PAGE_TYPE_NAME ? <PageBreadcrumb workspaceSlug={workspace.slug} sectionSlug={section.slug} pageId={record.id} /> : null}
          <h1 tabIndex={-1} className="text-2xl font-semibold text-ink outline-none">
            {record.title}
          </h1>
          <div className="flex gap-2">
            <Badge>{statusLabel(record.status)}</Badge>
            {archived ? <Badge tone="warning">Archived</Badge> : null}
          </div>
        </div>
        {writable ? (
          <div className="flex gap-2">
            {archived ? null : (
              <Link className={buttonVariants({ variant: 'secondary' })} to={editRecordPath(workspace.slug, section.slug, record.id)}>
                Edit
              </Link>
            )}
            <ConfirmDialog
              trigger={<Button variant="secondary">{archived ? 'Restore' : 'Archive'}</Button>}
              title={archived ? `Restore ${record.title}?` : `Archive ${record.title}?`}
              description={
                archived ? 'It shows in lists again, and can be changed.' : 'It leaves lists unless "Show archived" is ticked, and cannot be changed until it is restored.'
              }
              confirmLabel={archived ? 'Restore' : 'Archive'}
              onConfirm={() => move(archived ? 'restore' : 'archive')}
            />
          </div>
        ) : null}
      </div>

      <Notice notice={notice} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <section aria-label="Body" className="min-w-0 rounded-lg border border-border p-4">
          {record.body.trim() === '' ? <p className="text-ink-muted">No body yet.</p> : <Markdown source={record.body} />}
        </section>
        <section aria-labelledby="fields-heading" className="flex flex-col gap-3">
          <h2 id="fields-heading" className="sr-only">
            Fields
          </h2>
          <dl className="flex flex-col gap-3 text-sm">
            <Item term="Status">{statusLabel(record.status)}</Item>
            <Item term="Owner">
              <Owner candidates={candidates} ownerId={record.ownerId} links={links.state} />
            </Item>
            <Item term="Tags">
              <TagChips tags={record.tags} />
            </Item>
            <Item term="Review by">{record.reviewBy === null ? 'None' : formatCalendarDate(record.reviewBy)}</Item>
            {type.described.type.hasClassification ? (
              <Item term="Classification">{record.classification === null ? 'None' : classificationLabel(record.classification)}</Item>
            ) : null}
            {type.controls.map((control) => (
              <Item key={control.key} term={control.label}>
                <FieldValue control={control} value={Object.hasOwn(record.fields, control.key) ? record.fields[control.key] : undefined} candidates={candidates} />
              </Item>
            ))}
            <Item term="Updated">{formatTime(record.updatedAt)}</Item>
          </dl>
        </section>
      </div>

      {record.type === PERSON_TYPE_NAME ? <PersonOwnedPanel recordId={record.id} /> : null}

      <LinksPanel
        workspaceSlug={workspace.slug}
        record={record}
        declared={type.described.type.links}
        writable={writable}
        links={links.state}
        onChanged={links.reload}
      />
      <section aria-labelledby="history-heading" className="flex flex-col gap-2">
        <h2 id="history-heading" className="text-lg font-semibold text-ink">
          History
        </h2>
        {/* TODO(LIT-21): each revision, with who changed what and through which surface. */}
        <p className="rounded-lg border border-dashed border-border-strong bg-surface-sunken p-4 text-ink-muted">
          The history of changes is not built yet. This is revision {record.revision}.
        </p>
      </section>
    </>
  )
}

/**
 * The record's owner: their name from the owner candidates, or else what the
 * owner link shows, which may be an archived Person or a restricted record.
 */
function Owner({
  candidates,
  ownerId,
  links,
}: {
  readonly candidates: readonly OwnerCandidate[]
  readonly ownerId: string | null
  readonly links: ReadState<RecordLinks>
}) {
  if (ownerId === null) {
    return <>None</>
  }

  const candidate = candidates.find((person) => person.id === ownerId)

  if (candidate !== undefined) {
    return <>{candidate.title}</>
  }

  const owner = links.kind === 'loaded' ? links.value.outgoing.find((link) => link.derived) : undefined

  return owner === undefined ? <>{HIDDEN_OWNER_LABEL}</> : <FarEnd far={owner.far} />
}

/** A record's tags, each a chip. An archived tag says so: it stays on the record, but is no longer offered. */
function TagChips({ tags }: { readonly tags: readonly RecordTag[] }) {
  if (tags.length === 0) {
    return <>None</>
  }

  return (
    <ul aria-label="Tags" className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <li key={tag.id}>
          <Badge tone={tag.archived ? 'warning' : 'accent'}>{tag.archived ? `${tag.name} (archived)` : tag.name}</Badge>
        </li>
      ))}
    </ul>
  )
}

function Item({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-medium text-ink-muted">{term}</dt>
      <dd className="text-ink">{children}</dd>
    </div>
  )
}
