import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import type { ContractingEntityOption, ControlValue, FieldControl } from './fieldControls.ts'
import { FieldInput } from './FieldInputs.tsx'
import { FieldValue } from './FieldValue.tsx'

/**
 * The single contracting entity picker (VEL-608), rendered alone: no type,
 * route or API is involved, only the control the schema gives.
 */

const entities: readonly ContractingEntityOption[] = [
  { key: 'north', name: 'North', archived: false },
  { key: 'south', name: 'South', archived: true },
  { key: 'east', name: 'East', archived: true },
]

const control: FieldControl = { key: 'holder', label: 'Holder', description: 'Who holds it.', required: true, kind: 'contractingEntity', entities }

/** The input with its own state, as the edit form holds it. Each change is kept in `sent`. */
function Picker({ initial, sent }: { readonly initial: string; readonly sent: ControlValue[] }) {
  const [value, setValue] = useState<ControlValue>(initial)

  return (
    <FieldInput
      control={control}
      value={value}
      problems={{ holder: ['Choose a current contracting entity'] }}
      candidates={[]}
      onChange={(next) => {
        sent.push(next)
        setValue(next)
      }}
    />
  )
}

function optionTexts(): readonly string[] {
  return within(screen.getByRole('combobox', { name: 'Holder' }))
    .getAllByRole('option')
    .map((option) => option.textContent ?? '')
}

describe('a single contracting entity field (VEL-608)', () => {
  it('offers current entries and the archived one the record holds, and keeps it on offer after another is chosen', async () => {
    const user = userEvent.setup()
    const sent: ControlValue[] = []
    render(<Picker initial="south" sent={sent} />)

    expect(optionTexts()).toEqual(['Choose…', 'North', 'South (archived)'])
    expect(screen.getByRole('combobox', { name: 'Holder' })).toHaveValue('south')
    expect(screen.getByRole('combobox', { name: 'Holder' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Choose a current contracting entity')).toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Holder' }), 'north')
    expect(sent).toEqual(['north'])
    expect(optionTexts()).toEqual(['Choose…', 'North', 'South (archived)'])
  })

  it('shows a key the list does not hold as itself, so saving does not change it', () => {
    render(<Picker initial="gone" sent={[]} />)

    expect(optionTexts()).toEqual(['Choose…', 'gone (not in the list)', 'North'])
    expect(screen.getByRole('combobox', { name: 'Holder' })).toHaveValue('gone')
  })

  it('offers an archived or unknown value that arrives after the form opened, such as from a newer version', () => {
    const input = (value: string) => <FieldInput control={control} value={value} problems={{}} candidates={[]} onChange={() => undefined} />
    const { rerender } = render(input('north'))
    expect(optionTexts()).toEqual(['Choose…', 'North'])

    rerender(input('east'))
    expect(optionTexts()).toEqual(['Choose…', 'North', 'East (archived)'])
    expect(screen.getByRole('combobox', { name: 'Holder' })).toHaveValue('east')

    rerender(input('gone'))
    expect(optionTexts()).toEqual(['Choose…', 'gone (not in the list)', 'North'])
    expect(screen.getByRole('combobox', { name: 'Holder' })).toHaveValue('gone')
  })

  it('shows the entry’s name on the record, falling back to the key', () => {
    const { unmount } = render(<FieldValue control={control} value="south" candidates={[]} />)
    expect(screen.getByText('South')).toBeInTheDocument()
    unmount()

    render(<FieldValue control={control} value="gone" candidates={[]} />)
    expect(screen.getByText('gone')).toBeInTheDocument()
  })
})

describe('a list of contracting entities, after the form opened (ADR-0025)', () => {
  const listControl: FieldControl = { key: 'parties', label: 'Parties', description: null, required: false, kind: 'contractingEntities', entities }

  it('offers an archived or unknown key that a newer version holds, ticked', () => {
    const input = (keys: readonly string[]) => <FieldInput control={listControl} value={keys} problems={{}} candidates={[]} onChange={() => undefined} />
    const { rerender } = render(input(['north']))
    const boxes = () =>
      within(screen.getByRole('group', { name: 'Parties (optional)' }))
        .getAllByRole('checkbox')
        .map((box) => `${box.parentElement?.textContent ?? ''}${(box as HTMLInputElement).checked ? ' ticked' : ''}`)

    expect(boxes()).toEqual(['North ticked'])

    rerender(input(['north', 'east', 'gone']))
    expect(boxes()).toEqual(['North ticked', 'East (archived) ticked', 'gone (not in the list) ticked'])
  })
})
