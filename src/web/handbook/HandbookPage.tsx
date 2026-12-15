import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, pointerWithin, useDndContext, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import { useId, useState } from 'react'
import { Link } from 'react-router'

import { messageOf } from '../api/request.ts'
import type { Tag } from '../api/tagApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { cn } from '../lib/cn.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { humanise } from '../records/fieldControls.ts'
import { statusLabel } from '../records/recordLabels.ts'
import { handbookRefusalMessage } from '../records/recordMessages.ts'
import { newRecordPath, recordPath } from '../records/recordSections.ts'
import { canWriteIn, useWorkspaceTags } from '../records/useRecordType.ts'
import { fetchHandbook, movePage } from './handbookApi.ts'
import { HANDBOOK_LIST_VIEW, newChildPagePath } from './handbookPaths.ts'
import type { HandbookPage as Page, PageMove } from './handbookApi.ts'
import { buildTree, dropMove, dropTargetId, keyboardMove, parseDropTargetId } from './treeMoves.ts'
import type { DropTarget, KeyboardMove, TreeNode } from './treeMoves.ts'

interface HandbookPageProps {
  readonly workspace: Workspace
  readonly section: Section
}

/**
 * The handbook section's landing screen: the workspace's pages as a tree.
 * Editors and owners move pages by dragging, or with the buttons on each
 * row: up, down, indent (under the page above) and outdent (after its
 * parent). Each move names the page's revision; when someone else changed
 * it first, the tree reloads and says so. Viewers see no controls, and no
 * drafts.
 *
 * Choosing a tag shows the pages with that tag as a flat list by title.
 */
export function HandbookPage({ workspace, section }: HandbookPageProps) {
  const tags = useWorkspaceTags(workspace.slug)
  const filtersId = useId()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [tagId, setTagId] = useState<string | null>(null)
  const [includeArchived, setIncludeArchived] = useState(false)
  const activeFilters = (tagId === null ? 0 : 1) + (includeArchived ? 1 : 0)
  const tree = useApiRead(
    (signal) => fetchHandbook(workspace.slug, { tagId, includeArchived }, signal),
    `${workspace.slug}:handbook:${tagId ?? ''}:${String(includeArchived)}`,
  )
  const writable = canWriteIn(workspace)

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Focusable from script only: the shell moves focus here after navigation. */}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          {section.label} in {workspace.name}
        </h1>
        <div className="flex gap-2">
          <Link className={buttonVariants({ variant: 'ghost' })} to={`/w/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(section.slug)}?view=${HANDBOOK_LIST_VIEW}`}>
            Show as a list
          </Link>
          {writable ? (
            <Link className={buttonVariants()} to={newRecordPath(workspace.slug, section.slug)}>
              New page
            </Link>
          ) : null}
        </div>
      </div>
      {tags.kind !== 'loaded' ? (
        <ReadStatus state={tags} what="the tags" />
      ) : (
        <div className="flex flex-col gap-3">
          <div>
            <Button type="button" variant="secondary" size="sm" aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen((current) => !current)}>
              {activeFilters === 0 ? 'Filter' : `Filter (${activeFilters})`}
            </Button>
          </div>
          {filtersOpen ? (
            <div id={filtersId}>
              <TreeFilters tags={tags.value} tagId={tagId} onTag={setTagId} includeArchived={includeArchived} onArchived={setIncludeArchived} />
            </div>
          ) : null}
        </div>
      )}
      {tree.state.kind !== 'loaded' ? (
        <ReadStatus state={tree.state} what="the handbook" />
      ) : (
        <HandbookBody workspace={workspace} section={section} pages={tree.state.value.pages} flat={tagId !== null} truncated={tree.state.value.truncated} onReload={tree.reload} />
      )}
    </div>
  )
}

function TreeFilters({
  tags,
  tagId,
  onTag,
  includeArchived,
  onArchived,
}: {
  readonly tags: readonly Tag[]
  readonly tagId: string | null
  readonly onTag: (tagId: string | null) => void
  readonly includeArchived: boolean
  readonly onArchived: (include: boolean) => void
}) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <Label>
        Tag
        <Select value={tagId ?? ''} onChange={(event) => onTag(event.target.value === '' ? null : event.target.value)}>
          <option value="">All pages, as a tree</option>
          {tags
            .filter((tag) => !tag.archived)
            .map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
        </Select>
      </Label>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" className="size-4 accent-accent" checked={includeArchived} onChange={(event) => onArchived(event.target.checked)} />
        Show archived pages
      </label>
    </div>
  )
}

interface BodyProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly pages: readonly Page[]
  readonly flat: boolean
  readonly truncated: boolean
  readonly onReload: () => void
}

/** What dnd-kit tells a screen reader about a drag handle. Dragging has no keyboard path of its own: the row's buttons are that path. */
const SCREEN_READER_INSTRUCTIONS = { draggable: 'To move this page without a mouse, use the move buttons on its row.' }

function HandbookBody({ workspace, section, pages, flat, truncated, onReload }: BodyProps) {
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  // The tree a move was sent from. The controls stay off until a newer tree arrives, so a second move
  // never goes out with the revision the first one replaced.
  const [movedFrom, setMovedFrom] = useState<readonly Page[] | null>(null)
  const [dragging, setDragging] = useState<Page | null>(null)
  const moving = movedFrom !== null && movedFrom === pages
  const writable = canWriteIn(workspace) && !flat
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))

  const apply = async (page: Page, move: PageMove): Promise<void> => {
    if (moving) {
      return
    }

    setMovedFrom(pages)
    setNotice(null)

    try {
      const result = await movePage(workspace.slug, page.id, page.revision, move)

      setNotice(result.kind === 'ok' ? { tone: 'success', text: `Moved ${page.title}.` } : { tone: 'error', text: handbookRefusalMessage(result.error) })
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: `Lumen could not move the page: ${messageOf(error)}` })
    }

    // After a refusal too: a stale page means the tree on screen is out of date.
    onReload()
  }

  const onDragStart = (event: DragStartEvent): void => {
    setDragging(pages.find((page) => page.id === String(event.active.id)) ?? null)
  }

  const onDragEnd = (event: DragEndEvent): void => {
    setDragging(null)
    const dragged = pages.find((page) => page.id === String(event.active.id))
    const target = event.over === null ? null : parseDropTargetId(String(event.over.id))
    const move = dragged === undefined || target === null ? null : dropMove(pages, dragged, target)

    if (dragged !== undefined && move !== null) {
      void apply(dragged, move)
    }
  }

  const rows = { workspace, section, pages, writable, moving, onMove: (page: Page, move: PageMove) => void apply(page, move) }

  return (
    <>
      <Notice notice={notice} />
      {truncated ? <p className="text-sm text-ink-muted">This handbook has more pages than Lumen shows at once. Some pages are missing here.</p> : null}
      {pages.length === 0 ? (
        <p className="text-ink-muted">{flat ? 'No pages have this tag.' : 'No pages yet.'}</p>
      ) : flat ? (
        <ul className="flex flex-col gap-1">
          {pages.map((page) => (
            <li key={page.id}>
              <PageSummary workspace={workspace} section={section} page={page} />
            </li>
          ))}
        </ul>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          // The drop bands open once a drag starts, so they must be measured again as they grow.
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          accessibility={{ screenReaderInstructions: SCREEN_READER_INSTRUCTIONS }}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragging(null)}
        >
          <ul aria-label="Handbook pages" className="flex flex-col">
            {buildTree(pages).map((node) => (
              <TreeRow key={node.page.id} node={node} {...rows} />
            ))}
          </ul>
          {writable ? <DropZone target={{ kind: 'end' }} label="Drop here to put a page last at the top" /> : null}
          {/* The page follows the pointer while it is dragged. */}
          <DragOverlay>{dragging === null ? null : <div className="rounded-md bg-surface px-3 py-1 text-ink shadow-md ring-1 ring-border">{dragging.title}</div>}</DragOverlay>
        </DndContext>
      )}
    </>
  )
}

/** A page's title, linking to it, with its status, kind and archive state. */
function PageSummary({ workspace, section, page }: { readonly workspace: Workspace; readonly section: Section; readonly page: Page }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Link className="text-ink hover:underline" to={recordPath(workspace.slug, section.slug, page.id)}>
        {page.title}
      </Link>
      {page.status === 'published' ? null : <Badge tone="warning">{statusLabel(page.status)}</Badge>}
      {page.kind === null ? null : <Badge>{humanise(page.kind)}</Badge>}
      {page.archived ? <Badge tone="warning">Archived</Badge> : null}
      {page.detached ? <span className="text-xs text-ink-muted">Its parent page is archived.</span> : null}
    </span>
  )
}

interface RowProps {
  readonly node: TreeNode
  readonly workspace: Workspace
  readonly section: Section
  readonly pages: readonly Page[]
  readonly writable: boolean
  readonly moving: boolean
  readonly onMove: (page: Page, move: PageMove) => void
}

function TreeRow(props: RowProps) {
  const { node, writable } = props

  return (
    <li className="flex flex-col">
      {writable && !node.page.detached && !node.page.archived ? <DropZone target={{ kind: 'before', pageId: node.page.id }} label={`Drop here to put a page before ${node.page.title}`} /> : null}
      {writable ? <EditableRow {...props} /> : <PageRow {...props} />}
      {node.children.length === 0 ? null : (
        <ul className="ml-6 flex flex-col border-l border-border pl-2">
          {node.children.map((child) => (
            <TreeRow key={child.page.id} {...props} node={child} />
          ))}
        </ul>
      )}
    </li>
  )
}

function PageRow({ node, workspace, section }: RowProps) {
  return (
    <div className="py-1">
      <PageSummary workspace={workspace} section={section} page={node.page} />
    </div>
  )
}

const KEYBOARD_MOVES: readonly { readonly direction: KeyboardMove; readonly label: string; readonly text: string }[] = [
  { direction: 'up', label: 'up', text: '↑' },
  { direction: 'down', label: 'down', text: '↓' },
  { direction: 'indent', label: 'in, under the page above', text: '→' },
  { direction: 'outdent', label: 'out, after its parent', text: '←' },
]

/** A row an editor can drag, drop a page into, move with buttons, or add a child page to. */
function EditableRow({ node, workspace, section, pages, moving, onMove }: RowProps) {
  const { page } = node
  const fixed = page.archived
  const draggable = useDraggable({ id: page.id, disabled: fixed })
  const droppable = useDroppable({ id: dropTargetId({ kind: 'inside', pageId: page.id }), disabled: fixed })

  return (
    <div
      ref={droppable.setNodeRef}
      className={cn('flex flex-wrap items-center justify-between gap-2 rounded-md px-1 py-1', droppable.isOver ? 'bg-accent-soft ring-2 ring-accent' : null, draggable.isDragging ? 'opacity-50' : null)}
    >
      <div className="flex items-center gap-2">
        {fixed ? null : (
          <button
            type="button"
            ref={draggable.setNodeRef}
            className="cursor-grab rounded px-1 text-ink-muted hover:bg-surface-sunken"
            aria-label={`Drag ${page.title}`}
            {...draggable.listeners}
            {...draggable.attributes}
          >
            ⠿
          </button>
        )}
        <PageSummary workspace={workspace} section={section} page={page} />
      </div>
      {fixed ? null : (
        <div className="flex items-center gap-1">
          {page.detached ? (
            <Button type="button" size="sm" variant="ghost" disabled={moving} onClick={() => onMove(page, { parentId: null, beforeId: null })}>
              Move to the top
            </Button>
          ) : (
            KEYBOARD_MOVES.map((control) => {
              const move = keyboardMove(pages, page, control.direction)

              return (
                <Button
                  key={control.direction}
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Move ${page.title} ${control.label}`}
                  title={`Move ${control.label}`}
                  disabled={moving || move === null}
                  onClick={() => (move === null ? undefined : onMove(page, move))}
                >
                  {control.text}
                </Button>
              )
            })
          )}
          <Link className={buttonVariants({ variant: 'ghost', size: 'sm' })} to={newChildPagePath(workspace.slug, section.slug, page.id)} aria-label={`New child page under ${page.title}`}>
            New child page
          </Link>
        </div>
      )}
    </div>
  )
}

/**
 * Where a dragged page can be dropped before a page, or at the end of the top
 * level. A thin gap at rest; while a page is dragged it opens into a band
 * large enough to aim at, saying what a drop there does.
 */
function DropZone({ target, label }: { readonly target: DropTarget; readonly label: string }) {
  const droppable = useDroppable({ id: dropTargetId(target) })
  const { active } = useDndContext()

  return (
    <div
      ref={droppable.setNodeRef}
      aria-hidden="true"
      className={cn(
        'rounded text-xs text-ink-muted',
        active === null ? 'h-1' : 'my-0.5 flex h-6 items-center border border-dashed border-border px-2',
        droppable.isOver ? 'border-accent bg-accent-soft text-ink' : null,
      )}
    >
      {active === null ? null : label}
    </div>
  )
}
