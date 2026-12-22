import { describe, expect, it } from 'vitest'

import { defaultItems } from '../../../web/src/testing/recordTypes.ts'
import { defaultRecordLayout, fieldItemId, LAYOUT_HEADING_MAX_CHARACTERS, LAYOUT_WIDTH_SHARE_MAX, layoutItems, layoutProblem, PANEL_KEY_MAX_CHARACTERS, placedPanelKeys } from './recordLayout.ts'
import type { FormActionsPlacement, RecordLayout, RecordLayoutShape } from './recordLayout.ts'

const plain: RecordLayoutShape = { hasClassification: false, hasExternalRefs: false, isPerson: false, fieldKeys: ['colour', 'due'] }
const everything: RecordLayoutShape = { hasClassification: true, hasExternalRefs: true, isPerson: true, fieldKeys: ['email'] }

/** A valid layout for `plain`: two sections, the first with a heading and two columns. */
const arranged: RecordLayout = {
  sections: [
    { heading: 'About', columns: [['status', 'owner', 'field:colour'], ['tags', 'reviewBy', 'field:due', 'updated']] },
    { columns: [['body', 'links', 'attachments', 'history']] },
  ],
}

describe('record layout items (VEL-649)', () => {
  it('names a field by its key', () => {
    expect(fieldItemId('colour')).toBe('field:colour')
  })

  it('lists the items every type has, in the record page’s order', () => {
    expect(layoutItems(plain)).toEqual(['status', 'owner', 'tags', 'reviewBy', 'field:colour', 'field:due', 'updated', 'body', 'links', 'attachments', 'history'])
  })

  it('adds classification, external references and owned records only for a type that has them', () => {
    expect(layoutItems(everything)).toEqual([
      'status',
      'owner',
      'tags',
      'reviewBy',
      'classification',
      'field:email',
      'updated',
      'body',
      'ownedRecords',
      'links',
      'externalRefs',
      'attachments',
      'history',
    ])
  })

  it('matches the default order the UI test fixtures use', () => {
    for (const shape of [plain, everything, { ...plain, hasClassification: true }, { ...plain, hasExternalRefs: true }]) {
      const fixture = defaultItems({
        name: shape.isPerson ? 'person' : 'test_widget',
        hasClassification: shape.hasClassification,
        externalRefs: shape.hasExternalRefs ? [{}] : [],
        fieldsSchema: { properties: Object.fromEntries(shape.fieldKeys.map((key) => [key, {}])) },
      })

      expect(fixture).toEqual(layoutItems(shape))
    }
  })

  it('gives the default layout as one section with no heading and one column of every item', () => {
    expect(defaultRecordLayout(plain)).toEqual({ sections: [{ columns: [layoutItems(plain)] }] })
    expect(layoutProblem(defaultRecordLayout(everything), everything)).toBeNull()
  })
})

describe('checking a declared layout (VEL-649)', () => {
  it('accepts a layout that places every item once', () => {
    expect(layoutProblem(arranged, plain)).toBeNull()
  })

  it('accepts an empty column beside a full one, since blank space can be deliberate', () => {
    expect(layoutProblem({ sections: [{ columns: [[], layoutItems(plain)] }] }, plain)).toBeNull()
    expect(layoutProblem({ sections: [{ columns: [layoutItems(plain), [], []] }] }, plain)).toBeNull()
  })

  it('accepts a whole-number width from 1 to 4 for each column, and no widths', () => {
    expect(layoutProblem({ sections: [{ columns: [layoutItems(plain), []], widths: [2, 1] }] }, plain)).toBeNull()
    expect(layoutProblem({ sections: [{ columns: [layoutItems(plain), [], []], widths: [1, LAYOUT_WIDTH_SHARE_MAX, 1] }] }, plain)).toBeNull()
    expect(defaultRecordLayout(plain).sections[0]).not.toHaveProperty('widths')
  })

  it('refuses widths that do not match the column count, or a share that is not a whole number from 1 to 4', () => {
    for (const widths of [[], [1], [1, 1, 1], [0, 1], [5, 1], [1.5, 1], [-1, 2], [Number.NaN, 1]]) {
      expect(layoutProblem({ sections: [{ columns: [layoutItems(plain), []], widths }] }, plain), String(widths)).toMatch(/width/u)
    }
  })

  it('accepts the form actions under the layout or in its last column, and none', () => {
    expect(layoutProblem({ ...arranged, formActions: 'below' }, plain)).toBeNull()
    expect(layoutProblem({ ...arranged, formActions: 'column' }, plain)).toBeNull()
    expect(defaultRecordLayout(plain)).not.toHaveProperty('formActions')
  })

  it('refuses any other placement of the form actions', () => {
    // Only a layout built outside the type checker can hold another value.
    expect(layoutProblem({ ...arranged, formActions: 'side' as FormActionsPlacement }, plain)).toMatch(/formActions/u)
  })

  it('refuses no sections, too few or too many columns, and a section with no items', () => {
    expect(layoutProblem({ sections: [] }, plain)).toBe('has no sections')
    expect(layoutProblem({ sections: [{ columns: [] }, ...arranged.sections] }, plain)).toMatch(/1 to 3 columns/u)
    expect(layoutProblem({ sections: [{ columns: [[], [], [], ['status']] }] }, plain)).toMatch(/1 to 3 columns/u)
    expect(layoutProblem({ sections: [...arranged.sections, { columns: [[], []] }] }, plain)).toMatch(/places no items/u)
  })

  it('refuses a blank heading, one with a space at either end, and one too long', () => {
    for (const heading of ['', '  ', ' About', 'About ', 'x'.repeat(LAYOUT_HEADING_MAX_CHARACTERS + 1)]) {
      const [first, second] = arranged.sections

      expect(layoutProblem({ sections: [{ ...first, heading, columns: first?.columns ?? [] }, ...(second === undefined ? [] : [second])] }, plain), heading).toMatch(/heading/u)
    }

    expect(layoutProblem({ sections: [{ heading: 'x'.repeat(LAYOUT_HEADING_MAX_CHARACTERS), columns: [layoutItems(plain)] }] }, plain)).toBeNull()
  })

  it('refuses an item the type does not have, an item placed twice, and an item left out', () => {
    const items = layoutItems(plain)

    expect(layoutProblem({ sections: [{ columns: [[...items, 'classification']] }] }, plain)).toBe('names "classification", which the type does not have')
    expect(layoutProblem({ sections: [{ columns: [[...items, 'field:missing']] }] }, plain)).toBe('names "field:missing", which the type does not have')
    expect(layoutProblem({ sections: [{ columns: [items, ['status']] }] }, plain)).toBe('places "status" twice')
    expect(layoutProblem({ sections: [{ columns: [items.filter((item) => item !== 'history' && item !== 'body')] }] }, plain)).toBe('leaves out "body", "history"')
  })
})

describe('panels of the instance’s own (ADR-0034)', () => {
  const withPanels = (...panels: readonly string[]): RecordLayout => ({ sections: [{ columns: [layoutItems(plain)] }, { heading: 'More', columns: [panels] }] })

  it('may be placed anywhere, and never have to be', () => {
    expect(layoutProblem(withPanels('panel:bookings', 'panel:room-2'), plain)).toBeNull()
    expect(layoutProblem(withPanels(`panel:${'k'.repeat(PANEL_KEY_MAX_CHARACTERS)}`), plain)).toBeNull()
    expect(layoutItems(everything).some((item) => item.startsWith('panel:'))).toBe(false)
  })

  it('refuses one placed twice', () => {
    expect(layoutProblem(withPanels('panel:bookings', 'panel:bookings'), plain)).toBe('places "panel:bookings" twice')
  })

  it.each(['panel:', 'panel:Bookings', 'panel:my_bookings', 'panel:-bookings', 'panel:a--b', 'panel: bookings', `panel:${'k'.repeat(PANEL_KEY_MAX_CHARACTERS + 1)}`])('refuses the badly formed %s', (item) => {
    expect(layoutProblem(withPanels(item), plain)).toContain(`names "${item}", and a panel's key must be`)
  })

  it('does not stand in for an item the type must place', () => {
    const items = layoutItems(plain).filter((item) => item !== 'history')

    expect(layoutProblem({ sections: [{ columns: [[...items, 'panel:history']] }] }, plain)).toBe('leaves out "history"')
  })

  it('are listed once each, sorted, across every layout', () => {
    expect(placedPanelKeys([withPanels('panel:zebra', 'panel:bookings'), defaultRecordLayout(plain), withPanels('panel:bookings', 'panel:alpha')])).toEqual(['alpha', 'bookings', 'zebra'])
    expect(placedPanelKeys([])).toEqual([])
  })
})
