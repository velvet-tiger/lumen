import { Fragment, useId } from 'react'
import type { CSSProperties, ReactNode } from 'react'

import type { RecordLayout } from './recordApi.ts'

/** Where an item is drawn, as far as the item needs to know. */
export interface LayoutItemContext {
  /** True when the item's section has a heading, so a panel's heading goes one level lower. */
  readonly underHeading: boolean
}

interface LayoutViewProps {
  readonly layout: RecordLayout
  /** Draws one item. Null draws nothing, and the item is skipped. */
  readonly renderItem: (id: string, context: LayoutItemContext) => ReactNode | null
  /**
   * The group an item belongs to, or null for none. Consecutive items of one
   * group in a column are drawn together by `renderGroup`, such as the field
   * values of a record page in one `<dl>`.
   */
  readonly groupOf?: (id: string) => string | null
  /**
   * Draws a run of one group's items. `columns` is the section's column
   * count. `nth` counts the group's runs across the whole layout from 0, so
   * each run can have its own name.
   */
  readonly renderGroup?: (group: string, drawn: readonly ReactNode[], columns: number, nth: number) => ReactNode
  /** Drawn at the foot of the last section's last column, such as a form's buttons. */
  readonly columnEnd?: ReactNode
}

/** A run of drawn items in one column: one item, or several of one group. */
interface Run {
  readonly ids: readonly string[]
  readonly group: string | null
  readonly drawn: readonly ReactNode[]
}

/** The column's items, drawn and split into runs. Items drawn as nothing are left out first, so they never split a group. */
function runsOf(ids: readonly string[], draw: (id: string) => ReactNode | null, groupOf: (id: string) => string | null): readonly Run[] {
  const runs: Run[] = []

  for (const id of ids) {
    const item = draw(id)

    if (item === null) {
      continue
    }

    const drawn = <Fragment key={id}>{item}</Fragment>
    const group = groupOf(id)
    const last = runs.at(-1)

    if (group !== null && last !== undefined && last.group === group) {
      runs[runs.length - 1] = { ids: [...last.ids, id], group, drawn: [...last.drawn, drawn] }
    } else {
      runs.push({ ids: [id], group, drawn: [drawn] })
    }
  }

  return runs
}

const GRID_COLUMNS: Readonly<Record<number, string>> = { 1: '', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3' }

/** The style of a section's grid that gives each column its share of the width, above the `md` breakpoint. */
type WidthsStyle = CSSProperties & { readonly '--layout-columns': string }

/**
 * The grid's classes and style for a section's columns. Equal widths use the
 * fixed classes. Shares go through a custom property, as `minmax(0, <n>fr)`
 * per column, so a long value cannot widen its column past its share. Below
 * `md` the columns always stack.
 */
function gridOf(columns: number, widths: readonly number[] | undefined): { readonly className: string; readonly style: WidthsStyle | undefined } {
  if (widths === undefined) {
    return { className: `grid grid-cols-1 gap-4 ${GRID_COLUMNS[columns] ?? ''}`, style: undefined }
  }

  return {
    className: 'grid grid-cols-1 gap-4 md:grid-cols-(--layout-columns)',
    style: { '--layout-columns': widths.map((share) => `minmax(0, ${share}fr)`).join(' ') },
  }
}

/** A section, named by its heading when it has one. */
function LayoutSection({ heading, children }: { readonly heading: string | undefined; readonly children: ReactNode }) {
  const headingId = useId()

  return (
    <section className="flex min-w-0 flex-col gap-4" {...(heading === undefined ? {} : { 'aria-labelledby': headingId })}>
      {heading === undefined ? null : (
        <h2 id={headingId} className="text-lg font-medium text-ink">
          {heading}
        </h2>
      )}
      {children}
    </section>
  )
}

/**
 * Draws a record layout (VEL-649): each section, with its heading when it has
 * one, as a grid of its columns. Below the `md` breakpoint the columns stack
 * into one, in column order, so the reading order follows the layout. A
 * section with nothing to draw is left out, its heading too.
 */
export function RecordLayoutView({ layout, renderItem, groupOf = () => null, renderGroup, columnEnd }: LayoutViewProps) {
  const hasColumnEnd = columnEnd !== undefined && columnEnd !== null
  // Counted in drawing order, top to bottom and left to right.
  const runsSoFar = new Map<string, number>()
  const nthOf = (group: string): number => {
    const nth = runsSoFar.get(group) ?? 0

    runsSoFar.set(group, nth + 1)
    return nth
  }

  return (
    <div className="flex flex-col gap-4">
      {layout.sections.map((section, sectionIndex) => {
        const context: LayoutItemContext = { underHeading: section.heading !== undefined }
        const grid = gridOf(section.columns.length, section.widths)
        const columns = section.columns.map((ids) => runsOf(ids, (id) => renderItem(id, context), groupOf))
        const isLast = sectionIndex === layout.sections.length - 1
        // A form draws nothing for a panel, so a section of panels alone has nothing for its heading to name.
        const isEmpty = columns.every((runs) => runs.length === 0)

        if (isEmpty && !(isLast && hasColumnEnd)) {
          return null
        }

        return (
          <LayoutSection key={sectionIndex} heading={isEmpty ? undefined : section.heading}>
            <div className={grid.className} style={grid.style}>
              {columns.map((runs, columnIndex) => (
                <div key={columnIndex} className="flex min-w-0 flex-col gap-4">
                  {runs.map((run) => (
                    <Fragment key={run.ids[0]}>
                      {run.group === null || renderGroup === undefined ? run.drawn : renderGroup(run.group, run.drawn, section.columns.length, nthOf(run.group))}
                    </Fragment>
                  ))}
                  {isLast && columnIndex === columns.length - 1 ? columnEnd : null}
                </div>
              ))}
            </div>
          </LayoutSection>
        )
      })}
    </div>
  )
}
