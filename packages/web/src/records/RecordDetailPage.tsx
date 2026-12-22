import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { coveragePath, hasCoverage } from '../compliance/coveragePaths.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { useHandbookChanges } from '../handbook/handbookChangesContext.ts'
import { PageBreadcrumb } from '../handbook/PageBreadcrumb.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { InstancePanel } from '../instance/InstancePanel.tsx'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { AttachmentsPanel } from './AttachmentsPanel.tsx'
import { ExternalRefsPanel } from './ExternalRefsPanel.tsx'
import { FieldValue } from './FieldValue.tsx'
import { Markdown } from './Markdown.tsx'
import { HistoryPanel } from './HistoryPanel.tsx'
import { FarEnd, LinksPanel } from './LinksPanel.tsx'
import { fetchRecord, fetchRecordLinks, moveRecord } from './recordApi.ts'
import type { LumenRecord, OwnerCandidate, ReadRecord, RecordLinks, RecordTag } from './recordApi.ts'
import { classificationLabel, formatCalendarDate, formatTime, HIDDEN_OWNER_LABEL, statusLabel } from './recordLabels.ts'
import { fieldItemId, isFieldLikeItem, panelKeyOf } from './recordLayout.ts'
import { RecordLayoutView } from './RecordLayoutView.tsx'
import type { LayoutItemContext } from './RecordLayoutView.tsx'
import { PanelHeadingLevel } from './panelHeadings.tsx'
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
 * One record of any type: its fields, markdown body, links, external
 * references, attachments and history, placed by the type's layout (VEL-649).
 * Editors and owners can revert to an earlier revision from the history. The owner reads from the owner
 * candidates, or from the record's owner link when the candidates leave the
 * owner out, as they do an archived Person. Editors and owners can edit, archive
 * and restore it; viewers see no controls that change it.
 */
export function RecordDetailPage({ workspace, section, typeName, recordId }: DetailProps) {
  const type = useRecordType(typeName)
  const candidates = useOwnerCandidates(workspace.slug)
  const record = useApiRead((signal) => fetchRecord(workspace.slug, recordId, signal), `${workspace.slug}:${recordId}`)
  const handbook = useHandbookChanges()
  // A page's title, status or archive state shows in the handbook's sidebar tree too.
  // The same function on each render, because an instance's own panel may depend on it in an effect.
  const { reload } = record
  const handbookChanged = handbook?.changed
  const onChanged = useCallback((): void => {
    reload()
    handbookChanged?.()
  }, [reload, handbookChanged])
  const [notice, setNotice] = useState<NoticeValue | null>(null)

  // A record of another type has no screen in this section: the same answer as a missing one.
  if (record.state.kind === 'loaded' && record.state.value.type !== typeName) {
    return <ReadStatus state={{ kind: 'refused', status: 404, error: 'not_found' }} what="the record" />
  }

  const loaded = record.state.kind === 'loaded' ? record.state.value : null

  // The heading is the same element in every state, so focus that lands on it
  // survives the record arriving.
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <RecordHeader
        workspace={workspace}
        section={section}
        title={loaded === null ? 'Record' : loaded.title}
        breadcrumb={
          loaded !== null && loaded.type === PAGE_TYPE_NAME ? (
            <PageBreadcrumb workspaceSlug={workspace.slug} sectionSlug={section.slug} pageId={loaded.id} />
          ) : null
        }
        badges={loaded === null ? null : <RecordBadges record={loaded} />}
        actions={
          loaded === null ? null : (
            <div className="flex gap-2">
              {/* Anyone who can read a Framework can read its coverage, unless it is archived or retired, which have none. */}
              {hasCoverage(loaded) ? (
                <Link className={buttonVariants({ variant: 'secondary' })} to={coveragePath(workspace.slug, section.slug, loaded.id)}>
                  Coverage
                </Link>
              ) : null}
              {canWriteIn(workspace) ? (
                <RecordActions workspace={workspace} section={section} record={loaded} onNotice={setNotice} onChanged={onChanged} />
              ) : null}
            </div>
          )
        }
      />
      <Notice notice={notice} />
      {loaded === null ? (
        <ReadStatus state={record.state} what="the record" />
      ) : type.kind !== 'loaded' ? (
        <ReadStatus state={type} what="this kind of record" />
      ) : candidates.kind !== 'loaded' ? (
        <ReadStatus state={candidates} what="the people who can own records" />
      ) : (
        <RecordDetail key={loaded.id} workspace={workspace} type={type.value} candidates={candidates.value} record={loaded} onChanged={onChanged} />
      )}
    </div>
  )
}

/**
 * The top of a record screen. Every state renders it in the same place, so the
 * heading keeps its element while the record loads.
 */
function RecordHeader({
  workspace,
  section,
  title,
  breadcrumb,
  badges,
  actions,
}: {
  readonly workspace: Workspace
  readonly section: Section
  readonly title: string
  readonly breadcrumb: ReactNode
  readonly badges: ReactNode
  readonly actions: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-2">
        <Link className="text-sm text-ink-muted hover:underline" to={`/w/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(section.slug)}`}>
          {section.label}
        </Link>
        {breadcrumb}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          {title}
        </h1>
        {badges}
      </div>
      {actions}
    </div>
  )
}

function RecordBadges({ record }: { readonly record: LumenRecord }) {
  return (
    <div className="flex gap-2">
      <Badge>{statusLabel(record.status)}</Badge>
      {record.archivedAt !== null ? <Badge tone="warning">Archived</Badge> : null}
    </div>
  )
}

/** Edit, and archive or restore. Each change reports through the notice, then reads the record again. */
function RecordActions({
  workspace,
  section,
  record,
  onNotice,
  onChanged,
}: {
  readonly workspace: Workspace
  readonly section: Section
  readonly record: LumenRecord
  readonly onNotice: (notice: NoticeValue) => void
  readonly onChanged: () => void
}) {
  const archived = record.archivedAt !== null

  const move = async (to: 'archive' | 'restore'): Promise<void> => {
    try {
      const result = await moveRecord(workspace.slug, record.id, record.revision, to)

      if (result.kind === 'saved') {
        onNotice({ tone: 'success', text: to === 'archive' ? `Archived ${record.title}.` : `Restored ${record.title}.` })
      } else {
        onNotice({ tone: 'error', text: result.kind === 'stale' ? `${recordRefusalMessage('stale')} The newer version is shown now.` : recordRefusalMessage(result.error) })
      }
    } catch (error: unknown) {
      onNotice({ tone: 'error', text: messageOf(error) })
      return
    }

    onChanged()
  }

  return (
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
  )
}

function RecordDetail({
  workspace,
  type,
  candidates,
  record,
  onChanged,
}: {
  readonly workspace: Workspace
  readonly type: LoadedType
  readonly candidates: readonly OwnerCandidate[]
  readonly record: ReadRecord
  readonly onChanged: () => void
}) {
  const writable = canWriteIn(workspace)
  // Keyed on the revision too, so an archive or restore reads the links again.
  const links = useApiRead((signal) => fetchRecordLinks(workspace.slug, record.id, signal), `${workspace.slug}:${record.id}:links:${record.revision}`)
  // A link made or removed leaves the record's revision alone, so the history's link changes need their own signal.
  const [linksVersion, setLinksVersion] = useState(0)
  const onLinksChanged = (): void => {
    links.reload()
    setLinksVersion((previous) => previous + 1)
  }

  const described = type.described.type
  // Stays true once a reference is seen, so removing the last one leaves the panel and its notice on screen (VEL-763).
  const [heldExternalRefs, setHeldExternalRefs] = useState(record.holdsExternalRefs)

  if (record.holdsExternalRefs && !heldExternalRefs) {
    setHeldExternalRefs(true)
  }

  const externalRefs = <ExternalRefsPanel workspaceSlug={workspace.slug} record={record} declared={described.externalRefs} writable={writable} onChanged={onChanged} />
  const fieldItem = (id: string): ReactNode | null => {
    switch (id) {
      case 'status':
        return <Item term="Status">{statusLabel(record.status)}</Item>
      case 'owner':
        return (
          <Item term="Owner">
            <Owner candidates={candidates} ownerId={record.ownerId} links={links.state} />
          </Item>
        )
      case 'tags':
        return (
          <Item term="Tags">
            <TagChips tags={record.tags} />
          </Item>
        )
      case 'reviewBy':
        return <Item term="Review by">{record.reviewBy === null ? 'None' : formatCalendarDate(record.reviewBy)}</Item>
      case 'classification':
        return described.hasClassification ? (
          <Item term="Classification">{record.classification === null ? 'None' : classificationLabel(record.classification)}</Item>
        ) : null
      case 'updated':
        return <Item term="Updated">{formatTime(record.updatedAt)}</Item>
    }

    const control = type.controls.find((candidate) => fieldItemId(candidate.key) === id)

    return control === undefined ? null : (
      <Item term={control.label}>
        <FieldValue control={control} value={Object.hasOwn(record.fields, control.key) ? record.fields[control.key] : undefined} candidates={candidates} />
      </Item>
    )
  }

  const panel = (id: string): ReactNode | null => {
    const panelKey = panelKeyOf(id)

    if (panelKey !== null) {
      return <InstancePanel key={`${workspace.slug}:${record.id}:${panelKey}`} workspace={workspace} panel={panelKey} record={record} reloadRecord={onChanged} />
    }

    switch (id) {
      case 'body':
        return (
          // An empty body is one line of plain text; only a written body sits in a card.
          record.body.trim() === '' ? (
            <section aria-label="Body" className="min-w-0">
              <p className="text-ink-muted">No body yet.</p>
            </section>
          ) : (
            <section aria-label="Body" className="min-w-0 rounded-lg border border-border bg-surface p-3">
              <Markdown source={record.body} shown={{ workspaceSlug: workspace.slug, recordId: record.id }} />
            </section>
          )
        )
      case 'ownedRecords':
        return record.type === PERSON_TYPE_NAME ? <PersonOwnedPanel recordId={record.id} /> : null
      case 'links':
        return (
          <LinksPanel workspaceSlug={workspace.slug} record={record} declared={described.links} writable={writable} links={links.state} onChanged={onLinksChanged} />
        )
      case 'externalRefs':
        return described.externalRefs.length === 0 ? null : externalRefs
      case 'attachments':
        return <AttachmentsPanel workspaceSlug={workspace.slug} record={record} writable={writable} acceptsUploads={described.acceptsAttachments} />
      case 'history':
        return (
          <HistoryPanel
            workspaceSlug={workspace.slug}
            record={record}
            controls={type.controls}
            candidates={candidates}
            writable={writable}
            onChanged={onChanged}
            linksVersion={linksVersion}
          />
        )
      default:
        return fieldItem(id)
    }
  }

  const renderItem = (id: string, context: LayoutItemContext): ReactNode | null => {
    const drawn = panel(id)

    // Under a section heading, a panel's heading goes one level lower.
    return drawn === null || !context.underHeading ? drawn : <PanelHeadingLevel level={3}>{drawn}</PanelHeadingLevel>
  }

  return (
    <div className="flex flex-col gap-4">
      <RecordLayoutView
        layout={described.layout}
        renderItem={renderItem}
        groupOf={(id) => (isFieldLikeItem(id) ? 'fields' : null)}
        renderGroup={(_group, drawn, _columns, nth) => (
          // One list per run of field values, so the HTML stays valid however the layout splits them.
          <section aria-label={nth === 0 ? 'Fields' : `Fields, part ${nth + 1}`}>
            <dl className="flex flex-col gap-3 text-sm">{drawn}</dl>
          </section>
        )}
      />
      {/* A type that takes no references has no place for them in its layout, but a record may hold some from before (VEL-763). */}
      {described.externalRefs.length === 0 && heldExternalRefs ? externalRefs : null}
    </div>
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
      <dt className="text-[11px] font-medium tracking-[0.05em] text-ink-muted uppercase">{term}</dt>
      <dd className="text-ink">{children}</dd>
    </div>
  )
}
