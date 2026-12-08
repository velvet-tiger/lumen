import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import type { RecordLayout } from '../recordApi.ts'
import { addSection, canRemoveSection, exportLayouts, moveItem, moveSection, reconcileLayout, removeSection, setColumnCount, setHeading, setWidths, widthChoices, widthsLabel } from './layoutDraft.ts'

const items = ['status', 'owner', 'field:colour', 'body', 'history']
const layout: RecordLayout = {
  sections: [
    { heading: 'About', columns: [['status', 'owner'], ['field:colour']] },
    { columns: [['body', 'history']] },
  ],
}

describe('moving an item in the Arrange editor (VEL-649)', () => {
  it('moves an item into another column and section', () => {
    expect(moveItem(layout, 'owner', { section: 1, column: 0, index: 1 }).sections.map((section) => section.columns)).toEqual([
      [['status'], ['field:colour']],
      [['body', 'owner', 'history']],
    ])
  })

  it('moves an item later in its own column, counting the place it leaves', () => {
    expect(moveItem(layout, 'body', { section: 1, column: 0, index: 2 }).sections[1]?.columns).toEqual([['history', 'body']])
    expect(moveItem(layout, 'history', { section: 1, column: 0, index: 0 }).sections[1]?.columns).toEqual([['history', 'body']])
  })

  it('moves an item into an empty column', () => {
    const widened = setColumnCount(layout, 1, 2)

    expect(moveItem(widened, 'status', { section: 1, column: 1, index: 0 }).sections[1]?.columns).toEqual([['body', 'history'], ['status']])
  })

  it('gives back the same layout when an item is dropped on its own place', () => {
    expect(moveItem(layout, 'owner', { section: 0, column: 0, index: 1 })).toBe(layout)
    expect(moveItem(layout, 'owner', { section: 0, column: 0, index: 2 })).toBe(layout)
    expect(moveItem(layout, 'status', { section: 0, column: 0, index: 0 })).toBe(layout)
  })

  it('changes nothing for an unknown item or a column that does not exist', () => {
    expect(moveItem(layout, 'links', { section: 0, column: 0, index: 0 })).toBe(layout)
    expect(moveItem(layout, 'status', { section: 4, column: 0, index: 0 })).toBe(layout)
  })
})

describe('changing sections in the Arrange editor (VEL-649)', () => {
  it('adds columns empty, and moves a removed column’s items to the end of the last column kept', () => {
    expect(setColumnCount(layout, 1, 3).sections[1]?.columns).toEqual([['body', 'history'], [], []])
    expect(setColumnCount(layout, 0, 1).sections[0]?.columns).toEqual([['status', 'owner', 'field:colour']])
    expect(setColumnCount(layout, 0, 9).sections[0]?.columns).toHaveLength(3)
    expect(setColumnCount(layout, 0, 0).sections[0]?.columns).toHaveLength(1)
  })

  it('adds an empty section, and removes only an empty one that is not the only section', () => {
    const added = addSection(layout)

    expect(added.sections[2]).toEqual({ columns: [[]] })
    expect(canRemoveSection(added, 2)).toBe(true)
    expect(removeSection(added, 2)).toEqual(layout)
    expect(removeSection(layout, 0)).toBe(layout)
    expect(canRemoveSection({ sections: [{ columns: [[]] }] }, 0)).toBe(false)
  })

  it('moves a section up or down, and not past either end', () => {
    expect(moveSection(layout, 1, -1).sections).toEqual([layout.sections[1], layout.sections[0]])
    expect(moveSection(layout, 0, -1)).toBe(layout)
    expect(moveSection(layout, 1, 1)).toBe(layout)
  })

  it('sets a heading as typed, and an empty one leaves the section without one', () => {
    expect(setHeading(layout, 1, 'Details ').sections[1]).toEqual({ heading: 'Details ', columns: [['body', 'history']] })
    expect(setHeading(layout, 0, '  ').sections[0]).toEqual({ columns: [['status', 'owner'], ['field:colour']] })
    expect(setHeading(layout, 0, 'x'.repeat(150)).sections[0]?.heading).toHaveLength(100)
  })
})

describe('keeping a draft whole (VEL-649)', () => {
  it('drops unknown ids and second places, and adds missing items to the last column of the last section', () => {
    const draft: RecordLayout = { sections: [{ columns: [['status', 'gone', 'status'], ['owner']] }, { columns: [['body'], ['history']] }] }

    expect(reconcileLayout(draft, items)).toEqual({ sections: [{ columns: [['status'], ['owner']] }, { columns: [['body'], ['history', 'field:colour']] }] })
  })

  it('leaves a whole draft as it is, and gives a draft with no sections every item', () => {
    expect(reconcileLayout(layout, items)).toEqual(layout)
    expect(reconcileLayout({ sections: [] }, items)).toEqual({ sections: [{ columns: [items] }] })
  })
})

describe('exporting drafts (VEL-649)', () => {
  it('gives every type’s draft in the core format, trimming headings and leaving out sections with no items', () => {
    const drafts = new Map<string, RecordLayout>([
      ['vendor', { sections: [{ heading: ' About ', columns: [['status']] }, { heading: 'Empty', columns: [[], []] }] }],
      ['contract', layout],
    ])

    expect(JSON.parse(exportLayouts(drafts))).toEqual({
      contract: layout,
      vendor: { sections: [{ heading: 'About', columns: [['status']] }] },
    })
    // An empty column beside a full one stays, so the column count does not change.
    expect(JSON.parse(exportLayouts(new Map([['vendor', { sections: [{ columns: [[], ['status'], []] }] }]])))).toEqual({ vendor: { sections: [{ columns: [[], ['status'], []] }] } })
    expect(Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(exportLayouts(drafts))))).toEqual(['contract', 'vendor'])
  })
})

describe('column widths in the Arrange editor (VEL-649)', () => {
  it('offers no widths for one column, and Equal then the presets for two and three', () => {
    expect(widthChoices(1)).toEqual([])
    expect(widthChoices(2).map(widthsLabel)).toEqual(['Equal', '2:1', '1:2', '3:1', '1:3'])
    expect(widthChoices(3).map(widthsLabel)).toEqual(['Equal', '2:1:1', '1:2:1', '1:1:2'])
  })

  it('sets widths, and Equal or matching shares leave none', () => {
    expect(setWidths(layout, 0, [2, 1]).sections[0]).toEqual({ heading: 'About', columns: [['status', 'owner'], ['field:colour']], widths: [2, 1] })
    expect(setWidths(setWidths(layout, 0, [2, 1]), 0, null).sections[0]).not.toHaveProperty('widths')
    expect(setWidths(layout, 0, [3, 3]).sections[0]).not.toHaveProperty('widths')
    expect(setWidths(layout, 0, [2, 1, 1])).toEqual(layout)
  })

  it('makes widths equal when the column count changes, and keeps them through a heading or a move', () => {
    const weighted = setWidths(layout, 0, [1, 3])

    expect(setColumnCount(weighted, 0, 3).sections[0]).not.toHaveProperty('widths')
    expect(setColumnCount(weighted, 0, 1).sections[0]).not.toHaveProperty('widths')
    expect(setHeading(weighted, 0, 'Renamed').sections[0]?.widths).toEqual([1, 3])
    expect(moveItem(weighted, 'body', { section: 0, column: 1, index: 0 }).sections[0]?.widths).toEqual([1, 3])
  })

  it('exports widths that differ and leaves out equal ones', () => {
    const drafts = new Map<string, RecordLayout>([
      ['vendor', { sections: [{ columns: [['status'], ['owner']], widths: [2, 1] }] }],
      ['contract', { sections: [{ columns: [['status'], ['owner']], widths: [2, 2] }] }],
    ])

    expect(JSON.parse(exportLayouts(drafts))).toEqual({
      contract: { sections: [{ columns: [['status'], ['owner']] }] },
      vendor: { sections: [{ columns: [['status'], ['owner']], widths: [2, 1] }] },
    })
  })
})
