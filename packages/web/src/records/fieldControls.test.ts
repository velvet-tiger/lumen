import { describe, expect, it } from 'vitest'

import {
  contractingEntityName,
  emptyRow,
  fieldControls,
  fieldsFromValues,
  filterableControls,
  formFieldPath,
  humanise,
  needsContractingEntities,
  sentRowIndexes,
  valuesFromFields,
  withContractingEntities,
} from './fieldControls.ts'
import { supportedPreferences } from './listPreferences.ts'
import { hiddenStatusesNotice, showHiddenLabel } from './recordLabels.ts'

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

describe('a list of text values and a Person picker', () => {
  const personSchema = {
    type: 'object',
    properties: {
      aliases: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 100 }, title: 'Aliases' },
      manager: { type: 'string', title: 'Manager', 'x-lumen-person': true },
    },
  }

  it('gives a list of plain text a list control, and a Person field a picker', () => {
    expect(fieldControls(personSchema)).toEqual([
      { key: 'aliases', label: 'Aliases', description: null, required: false, kind: 'list', maxItems: 3, itemMaxLength: 100 },
      { key: 'manager', label: 'Manager', description: null, required: false, kind: 'person' },
    ])
  })

  it('round-trips the values, trimming text and leaving out empty ones', () => {
    const controls = fieldControls(personSchema)
    const values = valuesFromFields(controls, { aliases: ['Postgres', 'On-call'], manager: 'person-2' })

    expect(values).toEqual({ aliases: ['Postgres', 'On-call'], manager: 'person-2' })
    expect(fieldsFromValues(controls, { aliases: ['', ' Postgres ', ''], manager: '' })).toEqual({ aliases: ['Postgres'] })
    expect(fieldsFromValues(controls, { aliases: [], manager: 'person-2' })).toEqual({ manager: 'person-2' })
  })

  it('maps the server’s value numbers back past empty values that were not sent', () => {
    const controls = fieldControls(personSchema)
    const indexes = sentRowIndexes(controls, { aliases: ['', 'Postgres', 'x'], manager: '' })

    expect(formFieldPath('aliases.1', indexes)).toBe('aliases.2')
  })
})

describe('a list of contracting entities (ADR-0025)', () => {
  const entitySchema = {
    type: 'object',
    properties: {
      parties: { type: 'array', title: 'Parties', minItems: 1, items: { type: 'string', pattern: '^[a-z0-9]+$', 'x-lumen-contracting-entity': true } },
      notes: { type: 'array', items: { type: 'string' } },
    },
    required: ['parties'],
  }
  const entities = [
    { key: 'north', name: 'North', archived: false },
    { key: 'south', name: 'South', archived: true },
  ]

  it('gives a list whose items carry the marker its own control, empty until the list is read', () => {
    const controls = fieldControls(entitySchema)

    expect(controls[0]).toEqual({ key: 'parties', label: 'Parties', description: null, required: true, kind: 'contractingEntities', entities: [] })
    expect(controls[1]?.kind).toBe('list')
    expect(needsContractingEntities(controls)).toBe(true)
    expect(needsContractingEntities(fieldControls(schema))).toBe(false)
    expect(withContractingEntities(controls, entities)[0]).toMatchObject({ kind: 'contractingEntities', entities })
    expect(withContractingEntities(controls, entities)[1]).toBe(controls[1])
  })

  it('names a key, falling back to the key itself', () => {
    expect(contractingEntityName(entities, 'south')).toBe('South')
    expect(contractingEntityName(entities, 'gone')).toBe('gone')
  })

  it('round-trips the keys, sending each once, and sends an empty required list so the server names it', () => {
    const controls = fieldControls(entitySchema)

    expect(valuesFromFields(controls, { parties: ['north', 7] })).toEqual({ parties: ['north'], notes: [] })
    expect(fieldsFromValues(controls, { parties: ['north', 'south', 'north'], notes: [] })).toEqual({ parties: ['north', 'south'] })
    expect(fieldsFromValues(controls, { parties: [], notes: [] })).toEqual({ parties: [] })
  })
})

describe('a single contracting entity (VEL-608)', () => {
  const entitySchema = {
    type: 'object',
    properties: {
      holder: { type: 'string', title: 'Holder', pattern: '^[a-z0-9]+$', 'x-lumen-contracting-entity': true },
      backup: { type: 'string', 'x-lumen-contracting-entity': true },
    },
    required: ['holder'],
  }
  const entities = [{ key: 'north', name: 'North', archived: false }]

  it('gives a text field that carries the marker its own control, empty until the list is read', () => {
    const controls = fieldControls(entitySchema)

    expect(controls[0]).toEqual({ key: 'holder', label: 'Holder', description: null, required: true, kind: 'contractingEntity', entities: [] })
    expect(controls[1]).toMatchObject({ key: 'backup', required: false, kind: 'contractingEntity' })
    expect(needsContractingEntities(controls)).toBe(true)
    expect(withContractingEntities(controls, entities)[0]).toMatchObject({ kind: 'contractingEntity', entities })
  })

  it('round-trips the key, leaves an empty optional one out, and sends an empty required one so the server names it', () => {
    const controls = fieldControls(entitySchema)

    expect(valuesFromFields(controls, { holder: 'north', backup: ['south'] })).toEqual({ holder: 'north', backup: '' })
    expect(fieldsFromValues(controls, { holder: 'north', backup: 'south' })).toEqual({ holder: 'north', backup: 'south' })
    expect(fieldsFromValues(controls, { holder: '', backup: '' })).toEqual({ holder: '' })
  })
})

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
        // A list of choices: a text box cannot show the choices.
        tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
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

describe('the toggle for hidden statuses', () => {
  it('names one status, two, or several in plain English', () => {
    expect(showHiddenLabel(['ended'])).toBe('Show ended')
    expect(showHiddenLabel(['ended', 'on_hold'])).toBe('Show ended and on hold')
    expect(showHiddenLabel(['ended', 'paused', 'retired'])).toBe('Show ended, paused and retired')
  })

  it('says on an empty list which statuses are hidden and how to show them', () => {
    expect(hiddenStatusesNotice(['ended'])).toBe('Ended records are hidden. Tick Show ended to see them.')
    expect(hiddenStatusesNotice(['ended', 'on_hold'])).toBe('Ended and on hold records are hidden. Tick Show ended and on hold to see them.')
  })
})

describe('saved list defaults', () => {
  it('keeps only filters the type, the offered owners and the workspace’s tags still support', () => {
    const filterable = filterableControls(fieldControls(schema))
    const saved = { status: 'gone', ownerId: 'person-1', tagId: 'tag-1', fields: { kind: 'worker', live: 'maybe', removed: 'x' }, sort: 'title', includeArchived: true, includeHidden: false } as const

    const sorts = ['updated', 'title', 'review_by'] as const

    expect(supportedPreferences(saved, { statuses: ['open'], ownerIds: ['person-1'], tagIds: ['tag-1'], filterable, sorts, defaultSort: 'updated', hidesStatuses: false })).toEqual({
      status: null,
      ownerId: 'person-1',
      tagId: 'tag-1',
      fields: { kind: 'worker' },
      sort: 'title',
      includeArchived: true,
      includeHidden: false,
    })
    // A tag deleted since, or another workspace's: the defaults are per type, not per workspace.
    expect(supportedPreferences(saved, { statuses: ['open'], ownerIds: ['person-1'], tagIds: ['tag-2'], filterable, sorts, defaultSort: 'updated', hidesStatuses: false }).tagId).toBeNull()
  })

  it('clears a saved "show hidden" for a type that hides nothing, and keeps it for one that does', () => {
    const filterable = filterableControls(fieldControls(schema))
    const saved = { status: null, ownerId: null, tagId: null, fields: {}, sort: 'title', includeArchived: false, includeHidden: true } as const
    const options = { statuses: ['open'], ownerIds: [], tagIds: [], filterable, sorts: ['updated', 'title', 'review_by'], defaultSort: 'updated' } as const

    expect(supportedPreferences(saved, { ...options, hidesStatuses: false }).includeHidden).toBe(false)
    expect(supportedPreferences(saved, { ...options, hidesStatuses: true }).includeHidden).toBe(true)
  })

  it('replaces a saved sort the type no longer offers with the type’s default', () => {
    const filterable = filterableControls(fieldControls(schema))
    const saved = { status: null, ownerId: null, tagId: null, fields: {}, sort: 'field:gone', includeArchived: false, includeHidden: false } as const
    const options = { statuses: ['open'], ownerIds: [], tagIds: [], filterable, defaultSort: 'field:due', hidesStatuses: false } as const

    expect(supportedPreferences(saved, { ...options, sorts: ['updated', 'title', 'review_by', 'field:due'] }).sort).toBe('field:due')
    expect(supportedPreferences({ ...saved, sort: 'field:due' }, { ...options, sorts: ['updated', 'title', 'review_by', 'field:due'] }).sort).toBe('field:due')
    expect(supportedPreferences({ ...saved, sort: 'title' }, { ...options, sorts: ['updated', 'title', 'review_by', 'field:due'] }).sort).toBe('title')
  })
})
