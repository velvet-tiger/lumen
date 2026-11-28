import { describe, expect, it } from 'vitest'

import { emptyRow, fieldControls, fieldsFromValues, filterableControls, formFieldPath, humanise, sentRowIndexes, valuesFromFields } from './fieldControls.ts'
import { supportedPreferences } from './listPreferences.ts'

const schema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['web_app', 'worker'] },
    summary: { type: 'string', maxLength: 2000, title: 'Summary', description: 'One paragraph.', 'x-lumen-multiline': true },
    contact: { type: 'string', format: 'email' },
    home: { type: 'string', format: 'uri' },
    startsOn: { type: 'string', format: 'date' },
    seats: { type: 'integer' },
    live: { type: 'boolean' },
    links: {
      type: 'array',
      items: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string', format: 'uri' } }, required: ['label', 'url'] },
    },
  },
  required: ['kind'],
  additionalProperties: false,
}

describe('controls from a type’s JSON Schema', () => {
  it('gives each kind of field its control, in the order declared, with labels from titles or names', () => {
    const controls = fieldControls(schema)

    expect(controls.map((control) => [control.key, control.kind, control.label, control.required])).toEqual([
      ['kind', 'select', 'Kind', true],
      ['summary', 'multiline', 'Summary', false],
      ['contact', 'text', 'Contact', false],
      ['home', 'text', 'Home', false],
      ['startsOn', 'date', 'Starts on', false],
      ['seats', 'number', 'Seats', false],
      ['live', 'boolean', 'Live', false],
      ['links', 'rows', 'Links', false],
    ])
    expect(controls[1]).toMatchObject({ description: 'One paragraph.', maxLength: 2000 })
    expect(controls[2]).toMatchObject({ inputType: 'email' })
    expect(controls[3]).toMatchObject({ inputType: 'url' })
    expect(controls[7]).toMatchObject({ columns: [{ key: 'label', required: true }, { key: 'url', inputType: 'url', required: true }] })
    expect(filterableControls(controls).map((control) => control.key)).toEqual(['kind', 'live'])
  })

  it('marks a shape it cannot show as unsupported, rather than dropping it', () => {
    const controls = fieldControls({
      type: 'object',
      properties: {
        nested: { type: 'object' },
        tags: { type: 'array', items: { type: 'string' } },
        grid: { type: 'array', items: { type: 'object', properties: { cells: { type: 'array' } } } },
        either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    })

    expect(controls.map((control) => control.kind)).toEqual(['unsupported', 'unsupported', 'unsupported', 'unsupported'])
    expect(fieldControls({ type: 'array' })).toEqual([expect.objectContaining({ kind: 'unsupported' })])
  })

  it('round-trips stored fields through the form, leaving empty optional values out', () => {
    const controls = fieldControls(schema)
    const stored = { kind: 'worker', seats: 3, live: true, links: [{ label: 'Repo', url: 'https://example.com' }] }
    const values = valuesFromFields(controls, stored)

    expect(values).toMatchObject({ kind: 'worker', summary: '', seats: '3', live: true, links: [{ label: 'Repo', url: 'https://example.com' }] })
    expect(fieldsFromValues(controls, values)).toEqual(stored)

    const links = controls[7]
    if (links?.kind !== 'rows') {
      throw new Error('Expected a rows control')
    }

    // A wholly empty row is dropped; a required value left empty is sent, so the server can name it.
    expect(fieldsFromValues(controls, { ...values, kind: '', links: [emptyRow(links)], live: false })).toEqual({ kind: '', seats: 3, live: false })
  })

  it('reads a camel-case or snake-case name as words', () => {
    expect(humanise('documentationLinks')).toBe('Documentation links')
    expect(humanise('personal_information')).toBe('Personal information')
  })

  it('maps the server’s row numbers back to the form’s, past empty rows that were not sent', () => {
    const controls = fieldControls(schema)
    const values = { ...valuesFromFields(controls, {}), links: [{ label: '', url: '' }, { label: 'Repo', url: 'x' }, { label: '', url: '' }, { label: 'B', url: 'y' }] }
    const indexes = sentRowIndexes(controls, values)

    expect(indexes).toEqual({ links: [1, 3] })
    expect(formFieldPath('links.0.url', indexes)).toBe('links.1.url')
    expect(formFieldPath('links.1', indexes)).toBe('links.3')
    expect(formFieldPath('links', indexes)).toBe('links')
    expect(formFieldPath('kind', indexes)).toBe('kind')
    expect(formFieldPath('links.9.url', indexes)).toBe('links.9.url')
  })
})

describe('saved list defaults', () => {
  it('keeps only filters the type and the offered owners still support', () => {
    const filterable = filterableControls(fieldControls(schema))

    expect(
      supportedPreferences(
        { status: 'gone', ownerId: 'person-1', fields: { kind: 'worker', live: 'maybe', removed: 'x' }, sort: 'title', includeArchived: true },
        { statuses: ['open'], ownerIds: ['person-1'], filterable },
      ),
    ).toEqual({ status: null, ownerId: 'person-1', fields: { kind: 'worker' }, sort: 'title', includeArchived: true })
  })
})
