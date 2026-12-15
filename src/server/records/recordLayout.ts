/**
 * Record layouts (VEL-649). A type may declare where each item of its record
 * page and its create and edit form goes: sections, each with an optional
 * heading and one to three columns of items. The record page and the form
 * both follow it. A type that declares none gets the default layout, the
 * order the screens had before layouts.
 *
 * A layout is plain data, so a layout designed on screen can be pasted into
 * a type's definition as it is.
 */

/** One section of a layout. */
export interface RecordLayoutSection {
  /** Shown as the section's heading. Left out: no heading. */
  readonly heading?: string
  /**
   * 1 to 3 columns, left to right. Each is an ordered list of item ids. A
   * column may be empty beside one that is not: blank space can be
   * deliberate. A section must place at least one item.
   */
  readonly columns: readonly (readonly string[])[]
  /**
   * Each column's share of the section's width, left to right: one whole
   * number from 1 to 4 per column. `[2, 1]` makes the first column twice as
   * wide as the second. Left out: equal widths.
   */
  readonly widths?: readonly number[]
}

/** Where the form's change notes and its Save and Cancel buttons go. */
export type FormActionsPlacement = 'below' | 'column'

/** The values `formActions` may take. */
export const FORM_ACTIONS_PLACEMENTS: readonly FormActionsPlacement[] = ['below', 'column']

/** Where each item of a record's page and form goes, top to bottom. */
export interface RecordLayout {
  readonly sections: readonly RecordLayoutSection[]
  /**
   * The form only: `column` puts the change notes and the Save and Cancel
   * buttons at the foot of the last section's last column, beside the body
   * rather than under it. Left out, or `below`: under the whole layout.
   */
  readonly formActions?: FormActionsPlacement
}

/** The most columns one section may have. */
export const LAYOUT_COLUMNS_MAX = 3

/** The largest share of a section's width one column may have. */
export const LAYOUT_WIDTH_SHARE_MAX = 4

/** The longest heading a section may have. */
export const LAYOUT_HEADING_MAX_CHARACTERS = 100

/** What a type's items depend on. */
export interface RecordLayoutShape {
  readonly hasClassification: boolean
  /** True when the type declares at least one external reference. */
  readonly hasExternalRefs: boolean
  /** True for the Person type, whose page lists the records the Person owns. */
  readonly isPerson: boolean
  /** The top-level keys of the type's fields, in schema order. */
  readonly fieldKeys: readonly string[]
}

/** The item id of a top-level typed field. */
export function fieldItemId(key: string): string {
  return `field:${key}`
}

/**
 * Every item a type's layout must place, in the default order: the record
 * page's order before layouts. Pure.
 */
export function layoutItems(shape: RecordLayoutShape): readonly string[] {
  return [
    'status',
    'owner',
    'tags',
    'reviewBy',
    ...(shape.hasClassification ? ['classification'] : []),
    ...shape.fieldKeys.map(fieldItemId),
    'updated',
    'body',
    ...(shape.isPerson ? ['ownedRecords'] : []),
    'links',
    ...(shape.hasExternalRefs ? ['externalRefs'] : []),
    'attachments',
    'history',
  ]
}

/** The layout of a type that declares none: one section, no heading, one column of every item in the default order. Pure. */
export function defaultRecordLayout(shape: RecordLayoutShape): RecordLayout {
  return { sections: [{ columns: [layoutItems(shape)] }] }
}

function headingProblem(heading: string | undefined, index: number): string | null {
  if (heading === undefined) {
    return null
  }

  if (heading.length === 0 || heading.trim() !== heading || heading.length > LAYOUT_HEADING_MAX_CHARACTERS) {
    return `section ${index + 1} needs a heading of 1 to ${LAYOUT_HEADING_MAX_CHARACTERS} characters, with no space at either end, or none`
  }

  return null
}

function sectionProblem(section: RecordLayoutSection, index: number): string | null {
  if (section.columns.length < 1 || section.columns.length > LAYOUT_COLUMNS_MAX) {
    return `section ${index + 1} must have 1 to ${LAYOUT_COLUMNS_MAX} columns`
  }

  const { widths } = section

  if (widths !== undefined && (widths.length !== section.columns.length || !widths.every((share) => Number.isInteger(share) && share >= 1 && share <= LAYOUT_WIDTH_SHARE_MAX))) {
    return `section ${index + 1} needs one width per column, each a whole number from 1 to ${LAYOUT_WIDTH_SHARE_MAX}, or none`
  }

  if (section.columns.every((column) => column.length === 0)) {
    return `section ${index + 1} places no items`
  }

  return headingProblem(section.heading, index)
}

/**
 * What is wrong with a declared layout for a type of this shape, or null when
 * nothing is. Every item the type has is placed exactly once, and nothing
 * else is. Pure.
 */
export function layoutProblem(layout: RecordLayout, shape: RecordLayoutShape): string | null {
  if (layout.sections.length === 0) {
    return 'has no sections'
  }

  if (layout.formActions !== undefined && !FORM_ACTIONS_PLACEMENTS.includes(layout.formActions)) {
    return `needs formActions of ${FORM_ACTIONS_PLACEMENTS.map((value) => `"${value}"`).join(' or ')}, or none`
  }

  for (const [index, section] of layout.sections.entries()) {
    const problem = sectionProblem(section, index)

    if (problem !== null) {
      return problem
    }
  }

  const required = layoutItems(shape)
  const placed = layout.sections.flatMap((section) => section.columns.flat())
  const seen = new Set<string>()

  for (const item of placed) {
    if (!required.includes(item)) {
      return `names "${item}", which the type does not have`
    }

    if (seen.has(item)) {
      return `places "${item}" twice`
    }

    seen.add(item)
  }

  const missing = required.filter((item) => !seen.has(item))

  return missing.length === 0 ? null : `leaves out ${missing.map((item) => `"${item}"`).join(', ')}`
}
