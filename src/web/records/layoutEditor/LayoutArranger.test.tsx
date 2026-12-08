import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

import type { RecordLayout } from '../recordApi.ts'
import { RecordLayoutView } from '../RecordLayoutView.tsx'
import type { LayoutDecoration } from '../RecordLayoutView.tsx'
import LayoutArranger from './LayoutArranger.tsx'

/** The Arrange editor drawing a stand-in screen: each item is a paragraph naming it. */
const served: RecordLayout = { sections: [{ columns: [['status', 'field:colour', 'body']] }] }

function renderArranger() {
  const draw = (layout: RecordLayout, decoration: LayoutDecoration | null) => (
    <RecordLayoutView layout={layout} renderItem={(id) => (id === 'body' ? null : <p>{`item ${id}`}</p>)} decoration={decoration} />
  )

  return render(<LayoutArranger typeName="test_widget" served={served} controls={[]} draw={draw} />)
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('the Arrange editor (VEL-649)', () => {
  it('draws the served layout with no draft, and handles and section controls while arranging', async () => {
    const user = userEvent.setup()
    renderArranger()

    expect(screen.getByText('item status')).toBeInTheDocument()
    expect(screen.queryByText('Draft layout')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Move Status' })).toBeNull()

    await user.click(screen.getByRole('switch', { name: 'Arrange' }))
    // Mouse only: the handle claims no keyboard dragging.
    expect(screen.getByRole('button', { name: 'Move Status' })).not.toHaveAttribute('aria-roledescription')
    expect(screen.getByText('Body (not shown on this screen)')).toBeInTheDocument()

    expect(screen.queryByRole('combobox', { name: 'Widths in section 1' })).toBeNull()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Columns in section 1' }), '2')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Widths in section 1' }), '2:1')
    expect(screen.getByRole('combobox', { name: 'Widths in section 1' })).toHaveValue('2:1')
    await user.click(screen.getByRole('button', { name: 'Add section' }))
    await user.type(screen.getByRole('textbox', { name: 'Heading of section 2' }), 'More')

    expect(screen.getByText('Draft layout')).toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem('lumen.layoutDraft.test_widget') ?? 'null')).toEqual({
      items: ['status', 'field:colour', 'body'],
      layout: { sections: [{ columns: [['status', 'field:colour', 'body'], []], widths: [2, 1] }, { heading: 'More', columns: [[]] }] },
    })
  })

  it('loads a draft saved before widths existed, with equal columns', () => {
    window.localStorage.setItem('lumen.layoutDraft.test_widget', JSON.stringify({ items: ['status', 'field:colour', 'body'], layout: { sections: [{ columns: [['status'], ['field:colour', 'body']] }] } }))
    renderArranger()

    expect(screen.getByText('Draft layout')).toBeInTheDocument()
    expect(screen.getByText('item status')).toBeInTheDocument()
    expect(document.querySelector('section > .grid')).toHaveClass('md:grid-cols-2')
  })

  it('keeps a stored draft whole, exports it, and resets it', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem('lumen.layoutDraft.test_widget', JSON.stringify({ items: ['status', 'field:colour', 'body'], layout: { sections: [{ heading: 'Top', columns: [['body', 'gone']] }] } }))
    window.localStorage.setItem('lumen.layoutDraft.other', JSON.stringify({ items: ['status', 'links'], layout: { sections: [{ columns: [['status']] }] } }))
    renderArranger()

    expect(screen.getByRole('heading', { name: 'Top' })).toBeInTheDocument()
    expect(screen.getByText('Draft layout')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Export' }))
    const exported = await screen.findByRole('textbox', { name: 'Exported layouts' })
    if (!(exported instanceof HTMLTextAreaElement)) {
      throw new Error('expected the export in a text area')
    }

    expect(JSON.parse(exported.value)).toEqual({
      // Another type's draft is made whole for the items stored with it.
      other: { sections: [{ columns: [['status', 'links']] }] },
      // Made whole for the type: the unknown id dropped, the missing items added at the end.
      test_widget: { sections: [{ heading: 'Top', columns: [['body', 'status', 'field:colour']] }] },
    })

    await user.click(within(screen.getByRole('group', { name: 'Layout editor' })).getByRole('button', { name: 'Reset' }))
    expect(screen.queryByText('Draft layout')).toBeNull()
    expect(window.localStorage.getItem('lumen.layoutDraft.test_widget')).toBeNull()
  })
})
