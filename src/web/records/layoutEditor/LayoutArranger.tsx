import { DndContext, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import type { DragEndEvent } from '@dnd-kit/core'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Input } from '../../components/ui/input.tsx'
import { Select } from '../../components/ui/select.tsx'
import type { FieldControl } from '../fieldControls.ts'
import type { RecordLayout } from '../recordApi.ts'
import { fieldKeyOf } from '../recordLayout.ts'
import type { LayoutDecoration, LayoutPlace } from '../RecordLayoutView.tsx'
import { clearDraft, readAllDrafts, readDraft, writeDraft } from './draftStorage.ts'
import {
  addSection,
  canRemoveSection,
  COLUMNS_MAX,
  exportLayouts,
  HEADING_MAX_CHARACTERS,
  locate,
  moveItem,
  moveSection,
  placedItems,
  removeSection,
  setColumnCount,
  setHeading,
  setWidths,
  widthChoices,
  widthsLabel,
} from './layoutDraft.ts'
import type { LayoutTarget } from './layoutDraft.ts'

/**
 * The temporary Arrange editor (VEL-649), for development only. The owner
 * drags the real items of a record page or form into place, and exports every
 * type's draft as JSON to paste into the type definitions. The screens load
 * it lazily behind `import.meta.env.DEV`, so a build leaves it out. Delete
 * this folder, and the two lazy entry points, before the branch merges.
 */

interface ArrangerProps {
  readonly typeName: string
  /** The layout the types API served: where a new draft starts. */
  readonly served: RecordLayout
  readonly controls: readonly FieldControl[]
  /** Draws the screen's layout, with the editor's decoration or none. */
  readonly draw: (layout: RecordLayout, decoration: LayoutDecoration | null) => ReactNode
}

const BUILT_IN_LABELS: Readonly<Record<string, string>> = {
  status: 'Status',
  owner: 'Owner',
  tags: 'Tags',
  reviewBy: 'Review by',
  classification: 'Classification',
  updated: 'Updated',
  body: 'Body',
  links: 'Links',
  externalRefs: 'External references',
  attachments: 'Attachments',
  history: 'History',
  ownedRecords: 'Owns',
}

function itemLabel(id: string, controls: readonly FieldControl[]): string {
  const key = fieldKeyOf(id)

  return key === null ? (BUILT_IN_LABELS[id] ?? id) : (controls.find((control) => control.key === key)?.label ?? key)
}

const DROP_ID = /^drop:(\d+):(\d+):(\d+)$/u

function dropId(target: LayoutTarget): string {
  return `drop:${target.section}:${target.column}:${target.index}`
}

function targetOf(id: string | number): LayoutTarget | null {
  const match = DROP_ID.exec(String(id))

  return match === null ? null : { section: Number(match[1]), column: Number(match[2]), index: Number(match[3]) }
}

export default function LayoutArranger({ typeName, served, controls, draw }: ArrangerProps) {
  const items = useMemo(() => placedItems(served), [served])
  const [draft, setDraft] = useState(() => readDraft(typeName, items))
  const [arranging, setArranging] = useState(false)
  const [exported, setExported] = useState<{ readonly json: string; readonly copied: boolean } | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const layout = draft ?? served

  const change = (next: RecordLayout): void => {
    writeDraft(typeName, items, next)
    setDraft(next)
  }

  const reset = (): void => {
    clearDraft(typeName)
    setDraft(null)
  }

  const exportAll = async (): Promise<void> => {
    // This type's draft as made whole on screen; other types' as last saved on their own screens.
    const drafts = new Map(readAllDrafts())

    if (draft !== null) {
      drafts.set(typeName, draft)
    }

    const json = exportLayouts(drafts)

    try {
      await navigator.clipboard.writeText(json)
      setExported({ json, copied: true })
    } catch (error: unknown) {
      // The browser refused the clipboard: the text area below still holds the JSON.
      if (!(error instanceof DOMException)) {
        throw error
      }

      setExported({ json, copied: false })
    }
  }

  const onDragEnd = (event: DragEndEvent): void => {
    const target = event.over === null ? null : targetOf(event.over.id)

    const next = target === null ? layout : moveItem(layout, String(event.active.id), target)

    // A drop back on the item's own place changes nothing, so it makes no draft.
    if (next !== layout) {
      change(next)
    }
  }

  const decoration: LayoutDecoration = {
    wrapItem: (id, drawn) => (
      <ArrangedItem id={id} label={itemLabel(id, controls)} target={locate(layout, id)}>
        {drawn}
      </ArrangedItem>
    ),
    drawSkipped: (id) => <p className="text-sm text-ink-muted">{itemLabel(id, controls)} (not shown on this screen)</p>,
    wrapColumn: (place, ids, drawn) => (
      <ArrangedColumn place={place} length={ids.length}>
        {drawn}
      </ArrangedColumn>
    ),
    sectionControls: (section) => <SectionControls layout={layout} section={section} onChange={change} />,
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Layout editor" className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-warning p-2 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" role="switch" checked={arranging} onChange={(event) => setArranging(event.target.checked)} />
          Arrange
        </label>
        {draft === null ? null : <Badge tone="warning">Draft layout</Badge>}
        {arranging ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => change(addSection(layout))}>
            Add section
          </Button>
        ) : null}
        {draft === null ? null : (
          <Button type="button" size="sm" variant="secondary" onClick={reset}>
            Reset
          </Button>
        )}
        <Button type="button" size="sm" variant="secondary" onClick={() => void exportAll()}>
          Export
        </Button>
        <span className="text-ink-muted">Development only.</span>
      </div>
      {exported === null ? null : (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-ink-muted">{exported.copied ? 'Copied every type’s draft layout.' : 'The clipboard was refused. Copy the layouts from here.'}</span>
          <textarea aria-label="Exported layouts" readOnly className="min-h-40 w-full rounded-md border border-input bg-surface p-2 font-mono text-xs" value={exported.json} />
        </div>
      )}
      {arranging ? (
        <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragEnd={onDragEnd}>
          {draw(layout, decoration)}
        </DndContext>
      ) : (
        draw(layout, null)
      )}
    </div>
  )
}

/** One item with its drag handle. Dropping another item on it puts that item before this one. */
function ArrangedItem({ id, label, target, children }: { readonly id: string; readonly label: string; readonly target: LayoutTarget | null; readonly children: ReactNode }) {
  const draggable = useDraggable({ id })
  const droppable = useDroppable({ id: target === null ? `none:${id}` : dropId(target), disabled: target === null })
  const { transform } = draggable

  return (
    <div
      ref={(node) => {
        draggable.setNodeRef(node)
        droppable.setNodeRef(node)
      }}
      className={`flex gap-2 rounded-md border p-2 ${droppable.isOver ? 'border-accent' : 'border-dashed border-border'} ${draggable.isDragging ? 'opacity-60' : ''}`}
      style={transform === null ? undefined : { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, zIndex: 30, position: 'relative' }}
    >
      {/* The handle alone starts a drag, so the inputs inside stay usable. */}
      <button
        type="button"
        ref={draggable.setActivatorNodeRef}
        className="h-fit cursor-grab rounded px-1 text-ink-muted hover:bg-sidebar-hover"
        aria-label={`Move ${label}`}
        title="Drag with the mouse"
        // Only the mouse moves an item. Out of the tab order, the handle offers keyboard users nothing it cannot do.
        tabIndex={-1}
        {...draggable.listeners}
      >
        ⠿
      </button>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** A column, with a place at its end to drop an item, which an empty column needs. */
function ArrangedColumn({ place, length, children }: { readonly place: LayoutPlace; readonly length: number; readonly children: ReactNode }) {
  const droppable = useDroppable({ id: dropId({ ...place, index: length }) })

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md bg-warning-soft/30 p-1">
      {children}
      <div ref={droppable.setNodeRef} className={`min-h-10 rounded-md border border-dashed p-2 text-xs text-ink-muted ${droppable.isOver ? 'border-accent' : 'border-border'}`}>
        Drop here to put an item at the end of this column
      </div>
    </div>
  )
}

/** A section's heading, column count, order and removal. */
function SectionControls({ layout, section, onChange }: { readonly layout: RecordLayout; readonly section: number; readonly onChange: (layout: RecordLayout) => void }) {
  const current = layout.sections[section]

  if (current === undefined) {
    return null
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-warning p-2 text-sm">
      <span className="font-medium">Section {section + 1}</span>
      <Input
        aria-label={`Heading of section ${section + 1}`}
        className="max-w-xs"
        placeholder="No heading"
        maxLength={HEADING_MAX_CHARACTERS}
        value={current.heading ?? ''}
        onChange={(event) => onChange(setHeading(layout, section, event.target.value))}
        // Enter here must not save the form the layout sits in.
        onKeyDown={(event) => (event.key === 'Enter' ? event.preventDefault() : undefined)}
      />
      <Select
        aria-label={`Columns in section ${section + 1}`}
        className="w-auto"
        value={String(current.columns.length)}
        onChange={(event) => onChange(setColumnCount(layout, section, Number(event.target.value)))}
      >
        {Array.from({ length: COLUMNS_MAX }, (_unused, index) => (
          <option key={index} value={String(index + 1)}>
            {index + 1} {index === 0 ? 'column' : 'columns'}
          </option>
        ))}
      </Select>
      <WidthsSelect layout={layout} section={section} onChange={onChange} />
      <Button type="button" size="sm" variant="ghost" disabled={section === 0} onClick={() => onChange(moveSection(layout, section, -1))}>
        Up
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={section === layout.sections.length - 1} onClick={() => onChange(moveSection(layout, section, 1))}>
        Down
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={!canRemoveSection(layout, section)} onClick={() => onChange(removeSection(layout, section))}>
        Remove
      </Button>
    </div>
  )
}

/** The section's column widths, from the presets for its column count. One column has none to choose. */
function WidthsSelect({ layout, section, onChange }: { readonly layout: RecordLayout; readonly section: number; readonly onChange: (layout: RecordLayout) => void }) {
  const current = layout.sections[section]
  const choices = widthChoices(current?.columns.length ?? 1)

  if (current === undefined || choices.length === 0) {
    return null
  }

  const label = widthsLabel(current.widths)
  // Widths a type declared that are not a preset still show, so the select never claims another choice.
  const listed = choices.some((choice) => widthsLabel(choice) === label) ? choices : [...choices, current.widths ?? null]

  return (
    <Select
      aria-label={`Widths in section ${section + 1}`}
      className="w-auto"
      value={label}
      onChange={(event) => onChange(setWidths(layout, section, listed.find((choice) => widthsLabel(choice) === event.target.value) ?? null))}
    >
      {listed.map((choice) => (
        <option key={widthsLabel(choice)} value={widthsLabel(choice)}>
          {widthsLabel(choice)}
        </option>
      ))}
    </Select>
  )
}
