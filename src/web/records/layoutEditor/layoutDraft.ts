import type { RecordLayout, RecordLayoutSection } from '../recordApi.ts'

/**
 * The pure rules of the temporary Arrange editor (VEL-649): moving items,
 * changing sections, keeping a draft whole, and exporting drafts in the core
 * layout format. Deleted with the editor before the branch merges.
 */

/** The most columns a section may have. The server refuses more. */
export const COLUMNS_MAX = 3

/** The longest heading the server takes. */
export const HEADING_MAX_CHARACTERS = 100

/** A place to put an item: before `index` in one column of one section. */
export interface LayoutTarget {
  readonly section: number
  readonly column: number
  readonly index: number
}

/** Every item a layout places, top to bottom and left to right. Pure. */
export function placedItems(layout: RecordLayout): readonly string[] {
  return layout.sections.flatMap((section) => section.columns.flat())
}

/** Where an item is, or null when the layout does not place it. Pure. */
export function locate(layout: RecordLayout, id: string): LayoutTarget | null {
  for (const [section, { columns }] of layout.sections.entries()) {
    for (const [column, ids] of columns.entries()) {
      const index = ids.indexOf(id)

      if (index !== -1) {
        return { section, column, index }
      }
    }
  }

  return null
}

function withColumns(section: RecordLayoutSection, columns: readonly (readonly string[])[]): RecordLayoutSection {
  return { ...section, columns }
}

/** A section with only the optional parts given. Pure. */
function sectionOf(heading: string | undefined, columns: readonly (readonly string[])[], widths: readonly number[] | undefined): RecordLayoutSection {
  return { ...(heading === undefined ? {} : { heading }), columns, ...(widths === undefined ? {} : { widths }) }
}

/** The width presets the editor offers for each column count. Equal widths are not among them: they are no widths at all. */
const WIDTH_PRESETS: Readonly<Record<number, readonly (readonly number[])[]>> = {
  2: [
    [2, 1],
    [1, 2],
    [3, 1],
    [1, 3],
  ],
  3: [
    [2, 1, 1],
    [1, 2, 1],
    [1, 1, 2],
  ],
}

/**
 * The widths a section of this many columns may be given: null for equal,
 * then each preset. One column has no choice, so none. Pure.
 */
export function widthChoices(columns: number): readonly (readonly number[] | null)[] {
  const presets = WIDTH_PRESETS[columns]

  return presets === undefined ? [] : [null, ...presets]
}

/** How the editor names widths, such as "2:1", or "Equal" for none. Pure. */
export function widthsLabel(widths: readonly number[] | null | undefined): string {
  return widths === null || widths === undefined || areEqual(widths) ? 'Equal' : widths.join(':')
}

/** True when every column has the same share, which is the same as no widths. Pure. */
function areEqual(widths: readonly number[]): boolean {
  return widths.every((share) => share === widths[0])
}

/** The section with these widths, or equal widths for null or for shares that are all the same. Widths that do not match the column count change nothing. Pure. */
export function setWidths(layout: RecordLayout, sectionIndex: number, widths: readonly number[] | null): RecordLayout {
  return {
    sections: layout.sections.map((section, index) => {
      if (index !== sectionIndex || (widths !== null && widths.length !== section.columns.length)) {
        return section
      }

      return sectionOf(section.heading, section.columns, widths === null || areEqual(widths) ? undefined : widths)
    }),
  }
}

/**
 * The draft made whole for the type's current items: an id the type no
 * longer has, or a second place for one, is dropped, and an item the draft
 * leaves out goes at the end of the last column of the last section. Pure.
 */
export function reconcileLayout(draft: RecordLayout, items: readonly string[]): RecordLayout {
  const known = new Set(items)
  const seen = new Set<string>()
  const keep = (id: string): boolean => {
    if (!known.has(id) || seen.has(id)) {
      return false
    }

    seen.add(id)
    return true
  }
  const sections = draft.sections.map((section) => withColumns(section, section.columns.map((ids) => ids.filter(keep))))
  const missing = items.filter((id) => !seen.has(id))

  if (sections.length === 0) {
    return { sections: [{ columns: [missing] }] }
  }

  if (missing.length === 0) {
    return { sections }
  }

  const last = sections.length - 1

  return {
    sections: sections.map((section, index) =>
      index === last ? withColumns(section, section.columns.map((ids, column) => (column === section.columns.length - 1 ? [...ids, ...missing] : ids))) : section,
    ),
  }
}

/**
 * The layout with one item moved to `target`. An item the layout does not
 * place, a target that does not exist, or the item's own place changes
 * nothing, and the same layout comes back. Pure.
 */
export function moveItem(layout: RecordLayout, id: string, target: LayoutTarget): RecordLayout {
  const from = locate(layout, id)
  const targetColumn = layout.sections[target.section]?.columns[target.column]

  if (from === null || targetColumn === undefined) {
    return layout
  }

  const sameColumn = from.section === target.section && from.column === target.column
  // Taking the item out first shifts the later places in its own column up by one.
  const index = Math.max(0, Math.min(sameColumn && from.index < target.index ? target.index - 1 : target.index, targetColumn.length - (sameColumn ? 1 : 0)))

  if (sameColumn && index === from.index) {
    return layout
  }
  const removed = layout.sections.map((section, sectionIndex) =>
    sectionIndex === from.section ? withColumns(section, section.columns.map((ids, column) => (column === from.column ? ids.filter((item) => item !== id) : ids))) : section,
  )

  return {
    sections: removed.map((section, sectionIndex) =>
      sectionIndex === target.section
        ? withColumns(
            section,
            section.columns.map((ids, column) => {
              if (column !== target.column) {
                return ids
              }

              return [...ids.slice(0, index), id, ...ids.slice(index)]
            }),
          )
        : section,
    ),
  }
}

/**
 * The section with `count` columns, from 1 to 3. New columns start empty.
 * The items of removed columns go at the end of the last column kept, so no
 * item is lost. A new count makes the widths equal again. Pure.
 */
export function setColumnCount(layout: RecordLayout, sectionIndex: number, count: number): RecordLayout {
  const wanted = Math.max(1, Math.min(COLUMNS_MAX, Math.trunc(count)))

  return {
    sections: layout.sections.map((section, index) => {
      if (index !== sectionIndex || wanted === section.columns.length) {
        return section
      }

      if (wanted > section.columns.length) {
        return sectionOf(section.heading, [...section.columns, ...Array.from({ length: wanted - section.columns.length }, () => [])], undefined)
      }

      const kept = section.columns.slice(0, wanted)
      const moved = section.columns.slice(wanted).flat()

      return sectionOf(
        section.heading,
        kept.map((ids, column) => (column === wanted - 1 ? [...ids, ...moved] : ids)),
        undefined,
      )
    }),
  }
}

/** The layout with an empty one-column section added at the end. Pure. */
export function addSection(layout: RecordLayout): RecordLayout {
  return { sections: [...layout.sections, { columns: [[]] }] }
}

/** True when a section places no items and is not the only one, so removing it loses nothing. Pure. */
export function canRemoveSection(layout: RecordLayout, sectionIndex: number): boolean {
  const section = layout.sections[sectionIndex]

  return layout.sections.length > 1 && section !== undefined && section.columns.every((ids) => ids.length === 0)
}

/** The layout without an empty section. A section with items, or the only one, stays. Pure. */
export function removeSection(layout: RecordLayout, sectionIndex: number): RecordLayout {
  return canRemoveSection(layout, sectionIndex) ? { sections: layout.sections.filter((_section, index) => index !== sectionIndex) } : layout
}

/** The layout with one section moved up (-1) or down (1). A move past either end changes nothing. Pure. */
export function moveSection(layout: RecordLayout, sectionIndex: number, step: -1 | 1): RecordLayout {
  const other = sectionIndex + step
  const moving = layout.sections[sectionIndex]
  const swapped = layout.sections[other]

  if (moving === undefined || swapped === undefined) {
    return layout
  }

  return { sections: layout.sections.map((section, index) => (index === sectionIndex ? swapped : index === other ? moving : section)) }
}

/**
 * The section with a heading as typed, cut to the longest the server takes.
 * Empty leaves the section without one. Spaces stay while the person types;
 * the export trims them. Pure.
 */
export function setHeading(layout: RecordLayout, sectionIndex: number, text: string): RecordLayout {
  const heading = text.slice(0, HEADING_MAX_CHARACTERS)

  return {
    sections: layout.sections.map((section, index) => {
      if (index !== sectionIndex) {
        return section
      }

      return sectionOf(heading.trim() === '' ? undefined : heading, section.columns, section.widths)
    }),
  }
}

/** A draft in the form a type declares: headings trimmed, equal widths left out, and sections that place nothing left out. Pure. */
function forExport(layout: RecordLayout): RecordLayout {
  return {
    sections: layout.sections
      .filter((section) => section.columns.some((ids) => ids.length > 0))
      .map((section) => {
        const heading = section.heading?.trim() ?? ''

        const widths = section.widths === undefined || areEqual(section.widths) ? undefined : section.widths

        return sectionOf(heading === '' ? undefined : heading, section.columns, widths)
      }),
  }
}

/** Every type's draft as one JSON object, `{ "<typeName>": RecordLayout }`, in type name order. Pure. */
export function exportLayouts(drafts: ReadonlyMap<string, RecordLayout>): string {
  const names = [...drafts.keys()].sort()

  return JSON.stringify(Object.fromEntries(names.flatMap((name) => {
    const draft = drafts.get(name)

    return draft === undefined ? [] : [[name, forExport(draft)]]
  })), null, 2)
}
