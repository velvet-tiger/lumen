import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { KELPIE_PROVIDER_DECLARATION } from '../externalRefs/kelpieProvider.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { TEST_NOTE_TYPE, TEST_PERSON_TYPE, testRecordTypes } from '../testing/records.ts'
import { CONTRACTING_ENTITY_PICKER, PERSON_PICKER } from './fieldWidgets.ts'
import { defaultReviewDate, recordCheckIssues, reviewIntervalMonthsOf } from './recordRules.ts'
import { addMonths, calendarDate } from './reviewDate.ts'
import { contractingEntityFields, createRecordTypeRegistry, describeRecordType, EXTERNAL_REFS_PER_RECORD_MAX, editorOnlyStatusesOf, InvalidRecordTypeError, listRecordTypes, PERSON_RECORD_TYPE, TYPE_DESCRIPTION_MAX_CHARACTERS } from './recordTypes.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { layoutProblem } from './recordLayout.ts'
import { slugFromTitle } from './slug.ts'

describe('the record type registry', () => {
  it('finds a declared type and refuses an unknown one', () => {
    expect(testRecordTypes.find('test_note')).toBe(TEST_NOTE_TYPE)
    expect(testRecordTypes.find('no_such_type')).toBeNull()
    expect(describeRecordType(testRecordTypes, 'no_such_type')).toBeNull()
  })

  it('describes a type, with the JSON Schema of the fields a write must send', () => {
    const described = describeRecordType(testRecordTypes, 'test_note')

    expect(described).toMatchObject({
      name: 'test_note',
      statuses: ['draft', 'published'],
      reviewIntervalMonths: 6,
      hasClassification: true,
      ownerRequired: true,
      links: [
        { kind: 'about', targetType: 'person', label: 'About', inverseLabel: 'Notes about them' },
        { kind: 'relates_to', targetType: 'test_note', label: 'Relates to', inverseLabel: 'Related from' },
      ],
    })
    expect(described?.fieldsSchema).toMatchObject({
      type: 'object',
      properties: { topic: { type: 'string', minLength: 1 }, pages: { type: 'integer' } },
      required: ['topic'],
      additionalProperties: false,
    })
  })

  it('lists every type in the order declared, without their fields', () => {
    const listed = listRecordTypes(testRecordTypes)

    expect(listed.map((type) => type.name)).toEqual(['test_note', 'person', 'test_event'])
    expect(listed[0]).not.toHaveProperty('fields')
  })

  it('runs with Project, Person, Vendor, Contract, System, Page and the compliance types (VEL-535, VEL-537, VEL-534, VEL-608, VEL-536, VEL-533, VEL-567)', () => {
    expect(listRecordTypes(FIXTURE_RECORD_TYPES).map((type) => type.name)).toEqual(['project', 'person', 'vendor', 'contract', 'system', 'page', 'framework', 'obligation', 'control', 'evidence'])
  })

  it('gives every production type a description, which agents choose a type from (VEL-544)', () => {
    for (const type of listRecordTypes(FIXTURE_RECORD_TYPES)) {
      expect(type.description.trim(), type.name).not.toBe('')
      expect(type.description.length, type.name).toBeLessThanOrEqual(TYPE_DESCRIPTION_MAX_CHARACTERS)
    }
  })

  it('refuses a blank description, one with spaces at either end, or one too long (VEL-544)', () => {
    const build = (description: string) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, description }])

    expect(build('')).toThrow(InvalidRecordTypeError)
    expect(build('   ')).toThrow(InvalidRecordTypeError)
    expect(build(' A person. ')).toThrow(InvalidRecordTypeError)
    expect(build('x'.repeat(TYPE_DESCRIPTION_MAX_CHARACTERS + 1))).toThrow(InvalidRecordTypeError)
    expect(build('A person.')).not.toThrow()
  })

  it('gives a type with no sorts or columns of its own the built-in order and no columns', () => {
    expect(listRecordTypes(testRecordTypes)[0]).toMatchObject({
      sortableDateFields: [],
      defaultSort: 'updated',
      listColumns: [],
      hiddenStatuses: [],
      editorOnlyStatuses: [],
      bodyRequired: false,
      acceptsAttachments: true,
    })
  })

  it('says which types take attachments: all but those that say not (VEL-530)', () => {
    const accepting = new Map(listRecordTypes(testRecordTypes).map((type) => [type.name, type.acceptsAttachments]))

    expect(accepting.get('person')).toBe(false)
    expect([...accepting].filter(([name]) => name !== 'person').every(([, accepts]) => accepts)).toBe(true)
  })

  it('accepts editor-only statuses the type declares, and refuses an unknown one, a repeat, or keeping every status from viewers', () => {
    const build = (editorOnlyStatuses: readonly string[]) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, editorOnlyStatuses }])
    const registry = createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, editorOnlyStatuses: ['former'] }])

    expect(listRecordTypes(registry)[0]?.editorOnlyStatuses).toEqual(['former'])
    expect(editorOnlyStatusesOf(registry)).toEqual([{ type: 'person', status: 'former' }])
    expect(build(['gone'])).toThrow(InvalidRecordTypeError)
    expect(build(['former', 'former'])).toThrow(InvalidRecordTypeError)
    expect(build(['current', 'former'])).toThrow(InvalidRecordTypeError)
    expect(build([])).not.toThrow()
  })

  it('keeps draft pages, and nothing else, from viewers in production', () => {
    expect(editorOnlyStatusesOf(FIXTURE_RECORD_TYPES)).toEqual([{ type: 'page', status: 'draft' }])
  })

  it('accepts date fields to sort on, a default sort and list columns that name the type’s own fields', () => {
    const dated: RecordTypeDefinition = {
      ...TEST_PERSON_TYPE,
      fields: z.object({ role: z.string(), due: z.iso.date().optional(), count: z.number().optional() }).strict(),
      sortableDateFields: ['due'],
      defaultSort: 'field:due',
      listColumns: ['role', 'due', 'count'],
    }

    expect(listRecordTypes(createRecordTypeRegistry([dated]))[0]).toMatchObject({
      sortableDateFields: ['due'],
      defaultSort: 'field:due',
      listColumns: ['role', 'due', 'count'],
    })
  })

  it('refuses a sort on a field that is not a top-level date, a default sort it does not offer, and a column with more than one value', () => {
    const fields = z.object({ role: z.string(), due: z.iso.date().optional(), tags: z.array(z.string()).optional(), scores: z.array(z.number()).optional() }).strict()
    const build = (extra: Partial<RecordTypeDefinition>) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, fields, ...extra }])

    expect(build({ sortableDateFields: ['role'] })).toThrow(InvalidRecordTypeError)
    expect(build({ sortableDateFields: ['missing'] })).toThrow(InvalidRecordTypeError)
    expect(build({ sortableDateFields: ['due', 'due'] })).toThrow(InvalidRecordTypeError)
    expect(build({ defaultSort: 'field:due' })).toThrow(InvalidRecordTypeError)
    expect(build({ listColumns: ['scores'] })).toThrow(InvalidRecordTypeError)
    expect(build({ listColumns: ['missing'] })).toThrow(InvalidRecordTypeError)
    expect(build({ listColumns: ['role', 'role'] })).toThrow(InvalidRecordTypeError)
    expect(build({ sortableDateFields: ['due'], defaultSort: 'field:due', listColumns: ['role'] })).not.toThrow()
    expect(build({ defaultSort: 'title' })).not.toThrow()
  })

  it('refuses a malformed definition when it is built, not on the first write', () => {
    expect(() => createRecordTypeRegistry([TEST_PERSON_TYPE, TEST_PERSON_TYPE])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, name: 'Person' }])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, statuses: ['current', 'current'] }])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, reviewIntervalMonths: 0 }])).toThrow(InvalidRecordTypeError)
    const link = { kind: 'knows', targetType: 'person', label: 'Knows', inverseLabel: 'Known by' }
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, links: [{ ...link, kind: 'Owns' }] }])).toThrow(InvalidRecordTypeError)
    expect(createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, links: [link] }]).find('person')?.links).toEqual([link])
  })

  it('refuses a link with no label, a repeated kind and target type, and the owner link', () => {
    const link = { kind: 'knows', targetType: 'person', label: 'Knows', inverseLabel: 'Known by' }
    const withLinks = (links: readonly (typeof link)[]) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, links }])

    expect(withLinks([{ ...link, label: '' }])).toThrow(InvalidRecordTypeError)
    expect(withLinks([{ ...link, inverseLabel: '   ' }])).toThrow(InvalidRecordTypeError)
    expect(withLinks([{ ...link, label: ' Knows' }])).toThrow(InvalidRecordTypeError)
    expect(withLinks([{ ...link, label: 'k'.repeat(101) }])).toThrow(InvalidRecordTypeError)
    expect(withLinks([link, { ...link, label: 'Also knows' }])).toThrow(InvalidRecordTypeError)
    expect(withLinks([{ ...link, kind: 'owned_by' }])).toThrow(InvalidRecordTypeError)
    // The same kind to another type is a different link.
    expect(withLinks([link, { ...link, targetType: 'test_note' }])).not.toThrow()
  })

  it('accepts hidden statuses the type declares, and refuses an unknown one, a repeat, or hiding every status', () => {
    const build = (hiddenStatuses: readonly string[]) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, hiddenStatuses }])

    expect(listRecordTypes(createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, hiddenStatuses: ['former'] }]))[0]?.hiddenStatuses).toEqual(['former'])
    expect(build(['gone'])).toThrow(InvalidRecordTypeError)
    expect(build(['former', 'former'])).toThrow(InvalidRecordTypeError)
    expect(build(['current', 'former'])).toThrow(InvalidRecordTypeError)
    expect(build([])).not.toThrow()
  })

  it('refuses the Person picker anywhere but on a top-level text field', () => {
    const build = (fields: RecordTypeDefinition['fields']) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, name: 'test_meeting', fields }])

    expect(build(z.object({ chair: z.string().optional().meta(PERSON_PICKER) }).strict())).not.toThrow()
    expect(build(z.object({ chair: z.number().optional().meta(PERSON_PICKER) }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ chairs: z.array(z.string().meta(PERSON_PICKER)).optional() }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ rows: z.array(z.object({ who: z.string().meta(PERSON_PICKER) })).optional() }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ chair: z.string() }).strict().meta(PERSON_PICKER))).toThrow(InvalidRecordTypeError)
  })

  it('refuses the contracting entity picker anywhere but on the text items of a top-level list or on a top-level text field (ADR-0025, VEL-608)', () => {
    const build = (fields: RecordTypeDefinition['fields']) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, name: 'test_contract', fields }])

    expect(build(z.object({ parties: z.array(z.string().meta(CONTRACTING_ENTITY_PICKER)).optional() }).strict())).not.toThrow()
    expect(build(z.object({ party: z.string().optional().meta(CONTRACTING_ENTITY_PICKER) }).strict())).not.toThrow()
    expect(build(z.object({ party: z.string().meta(CONTRACTING_ENTITY_PICKER), parties: z.array(z.string().meta(CONTRACTING_ENTITY_PICKER)) }).strict())).not.toThrow()
    expect(build(z.object({ nested: z.object({ party: z.string().meta(CONTRACTING_ENTITY_PICKER) }).optional() }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ party: z.boolean().optional().meta(CONTRACTING_ENTITY_PICKER) }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ party: z.number().optional().meta(CONTRACTING_ENTITY_PICKER) }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ parties: z.array(z.string()).optional().meta(CONTRACTING_ENTITY_PICKER) }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ rows: z.array(z.object({ who: z.string().meta(CONTRACTING_ENTITY_PICKER) })).optional() }).strict())).toThrow(InvalidRecordTypeError)
    expect(build(z.object({ party: z.string() }).strict().meta(CONTRACTING_ENTITY_PICKER))).toThrow(InvalidRecordTypeError)
  })

  it('refuses a single link to a type with editor-only statuses, so a refusal cannot reveal a hidden record (VEL-608, ADR-0011)', () => {
    const singleTo = (targetType: string): RecordTypeDefinition => ({
      ...TEST_PERSON_TYPE,
      name: 'test_contract',
      links: [{ kind: 'for', targetType, label: 'For', inverseLabel: 'Contracts', single: true }],
    })
    const hidden: RecordTypeDefinition = { ...TEST_PERSON_TYPE, name: 'test_hidden', statuses: ['draft', 'live'], editorOnlyStatuses: ['draft'] }
    const shown: RecordTypeDefinition = { ...TEST_PERSON_TYPE, name: 'test_shown' }

    expect(() => createRecordTypeRegistry([singleTo('test_hidden'), hidden])).toThrow(/is single, but "test_hidden" has statuses only editors see/u)
    // Declared after the target or before it, the check is the same.
    expect(() => createRecordTypeRegistry([hidden, singleTo('test_hidden')])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([singleTo('test_shown'), shown])).not.toThrow()
    // Without `single`, a link to such a type is allowed.
    expect(() => createRecordTypeRegistry([{ ...singleTo('test_hidden'), links: [{ kind: 'for', targetType: 'test_hidden', label: 'For', inverseLabel: 'Contracts' }] }, hidden])).not.toThrow()
  })

  it('names the contracting entity fields of the production types, and whether each is a list', () => {
    expect(contractingEntityFields(FIXTURE_RECORD_TYPES.find('vendor') ?? TEST_NOTE_TYPE)).toEqual([{ key: 'contractingEntities', list: true }])
    expect(contractingEntityFields(FIXTURE_RECORD_TYPES.find('contract') ?? TEST_NOTE_TYPE)).toEqual([{ key: 'contractingEntity', list: false }])
    for (const name of ['framework', 'obligation', 'control']) {
      expect(contractingEntityFields(FIXTURE_RECORD_TYPES.find(name) ?? TEST_NOTE_TYPE), name).toEqual([{ key: 'appliesTo', list: true }])
    }

    expect(contractingEntityFields(FIXTURE_RECORD_TYPES.find('page') ?? TEST_NOTE_TYPE)).toEqual([{ key: 'appliesTo', list: true }])
    expect(contractingEntityFields(TEST_NOTE_TYPE)).toEqual([])
  })

  it('accepts a review interval field that is a top-level whole number, and refuses any other (decision 127)', () => {
    const fields = z.object({ role: z.string(), every: z.number().int().min(1).optional(), ratio: z.number().optional(), nested: z.object({ every: z.number().int() }).optional() }).strict()
    const build = (reviewIntervalField: string) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, fields, reviewIntervalField }])

    expect(build('every')).not.toThrow()
    expect(build('role')).toThrow(InvalidRecordTypeError)
    expect(build('ratio')).toThrow(InvalidRecordTypeError)
    expect(build('nested')).toThrow(InvalidRecordTypeError)
    expect(build('nested.every')).toThrow(InvalidRecordTypeError)
    expect(build('missing')).toThrow(InvalidRecordTypeError)
  })

  it('shows the review interval field in the summary, or null when the type has none', () => {
    const fields = z.object({ role: z.string(), every: z.number().int().min(1).optional() }).strict()
    const registry = createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, fields, reviewIntervalField: 'every' }])

    expect(listRecordTypes(registry)[0]?.reviewIntervalField).toBe('every')
    expect(describeRecordType(registry, 'person')?.reviewIntervalField).toBe('every')
    expect(listRecordTypes(testRecordTypes)[0]?.reviewIntervalField).toBeNull()
  })

  it('refuses a fields schema JSON Schema cannot describe', () => {
    // A custom check cannot be described as JSON Schema, so an agent could not discover the fields.
    const undescribable = z.object({ role: z.custom<string>((role) => typeof role === 'string') })
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, fields: undescribable }])).toThrow(InvalidRecordTypeError)
  })
})

describe('review dates', () => {
  it('adds calendar months, keeping to the last day of a shorter month', () => {
    expect(addMonths(new Date('2026-01-31T23:00:00Z'), 1)).toBe('2026-02-28')
    expect(addMonths(new Date('2028-01-31T00:00:00Z'), 1)).toBe('2028-02-29')
    expect(addMonths(new Date('2026-08-15T00:00:00Z'), 6)).toBe('2027-02-15')
    expect(addMonths(new Date('2026-05-31T00:00:00Z'), 12)).toBe('2027-05-31')
    expect(calendarDate(new Date('2026-11-29T13:00:00Z'))).toBe('2026-11-29')
  })
})

describe('a record’s own review interval (decision 127)', () => {
  const definition: RecordTypeDefinition = {
    ...TEST_PERSON_TYPE,
    fields: z.object({ role: z.string(), every: z.number().int().min(1).optional() }).strict(),
    reviewIntervalMonths: 12,
    reviewIntervalField: 'every',
  }
  const now = new Date('2026-01-31T10:00:00Z')

  it('uses the field when the record sets it, and the type’s interval when it does not', () => {
    expect(reviewIntervalMonthsOf(definition, { role: 'x', every: 3 })).toBe(3)
    expect(reviewIntervalMonthsOf(definition, { role: 'x' })).toBe(12)
    expect(defaultReviewDate(definition, { role: 'x', every: 1 }, now)).toBe('2026-02-28')
    expect(defaultReviewDate(definition, { role: 'x' }, now)).toBe('2027-01-31')
  })

  it('uses the type’s interval for a type with no such field, whatever the fields hold', () => {
    expect(reviewIntervalMonthsOf(TEST_PERSON_TYPE, { role: 'x', every: 3 })).toBe(12)
  })

  it('throws for a stored value the schema would never let through', () => {
    expect(() => reviewIntervalMonthsOf(definition, { role: 'x', every: 1.5 })).toThrow()
    expect(() => reviewIntervalMonthsOf(definition, { role: 'x', every: 'three' })).toThrow()
    expect(() => reviewIntervalMonthsOf(definition, { role: 'x', every: 0 })).toThrow()
  })
})

describe('a rule on status and fields together (decision 129)', () => {
  it('passes the status, the fields and today to the type’s rule, and finds nothing for a type with none', () => {
    const seen: unknown[] = []
    const definition: RecordTypeDefinition = {
      ...TEST_PERSON_TYPE,
      checkRecord: (record, today) => {
        seen.push({ record, today })
        return record.status === 'former' ? [{ path: 'fields.role', message: 'Say why' }] : []
      },
    }

    expect(recordCheckIssues(definition, { status: 'former', fields: { role: 'x' } }, '2026-12-06')).toEqual([{ path: 'fields.role', message: 'Say why' }])
    expect(recordCheckIssues(definition, { status: 'current', fields: { role: 'x' } }, '2026-12-06')).toEqual([])
    expect(seen).toEqual([
      { record: { status: 'former', fields: { role: 'x' } }, today: '2026-12-06' },
      { record: { status: 'current', fields: { role: 'x' } }, today: '2026-12-06' },
    ])
    expect(recordCheckIssues(TEST_PERSON_TYPE, { status: 'former', fields: {} }, '2026-12-06')).toEqual([])
  })
})

describe('slugs from titles', () => {
  it('gives lower-case words joined by single hyphens', () => {
    expect(slugFromTitle('Backup & Restore Policy')).toBe('backup-restore-policy')
    expect(slugFromTitle('  Café  Déjà vu  ')).toBe('cafe-deja-vu')
    expect(slugFromTitle('ISO/IEC 27001:2022')).toBe('iso-iec-27001-2022')
    expect(slugFromTitle('日本')).toBeNull()
    expect(slugFromTitle('a'.repeat(150))).toHaveLength(100)
    expect(slugFromTitle(`${'a'.repeat(99)} b`)).toBe('a'.repeat(99))
  })
})

describe('external reference declarations', () => {
  const KELPIE = { name: 'kelpie', displayName: 'Kelpie', objectTypes: [{ name: 'company', displayName: 'Company' }], searchable: true }
  const company = { provider: 'kelpie', objectType: 'company', label: 'Kelpie company' }
  const build = (externalRefs: NonNullable<RecordTypeDefinition['externalRefs']> | null, providers = [KELPIE]) => () =>
    createRecordTypeRegistry([externalRefs === null ? TEST_PERSON_TYPE : { ...TEST_PERSON_TYPE, externalRefs }], providers)

  it('accepts a declaration naming a registered provider and object type, and describes it', () => {
    expect(listRecordTypes(build([company])())[0]?.externalRefs).toEqual([{ ...company, providerDisplayName: 'Kelpie', objectTypeDisplayName: 'Company', searchable: true, contacts: false }])
    expect(listRecordTypes(build(null)())[0]?.externalRefs).toEqual([])
  })

  it('refuses an unknown provider, an unknown object type, a bad label and a repeat', () => {
    expect(build([company], [])).toThrow(InvalidRecordTypeError)
    expect(build([{ ...company, objectType: 'deal' }])).toThrow(InvalidRecordTypeError)
    expect(build([{ ...company, label: '' }])).toThrow(InvalidRecordTypeError)
    expect(build([company, company])).toThrow(InvalidRecordTypeError)
  })

  it('accepts a limit from 1 to the most a record may hold, and refuses any other (VEL-559)', () => {
    expect(build([{ ...company, limit: 1 }])).not.toThrow()
    expect(listRecordTypes(build([{ ...company, limit: EXTERNAL_REFS_PER_RECORD_MAX }])())[0]?.externalRefs).toEqual([
      { ...company, limit: EXTERNAL_REFS_PER_RECORD_MAX, providerDisplayName: 'Kelpie', objectTypeDisplayName: 'Company', searchable: true, contacts: false },
    ])
    expect(build([{ ...company, limit: 0 }])).toThrow(InvalidRecordTypeError)
    expect(build([{ ...company, limit: EXTERNAL_REFS_PER_RECORD_MAX + 1 }])).toThrow(InvalidRecordTypeError)
    expect(build([{ ...company, limit: 1.5 }])).toThrow(InvalidRecordTypeError)
  })

  it('describes contacts only for an object type whose provider lists them (VEL-559)', () => {
    const withContacts = { ...KELPIE, objectTypes: [{ name: 'company', displayName: 'Company', contacts: true }] }

    expect(listRecordTypes(build([company], [withContacts])())[0]?.externalRefs).toEqual([{ ...company, providerDisplayName: 'Kelpie', objectTypeDisplayName: 'Company', searchable: true, contacts: true }])
  })
})

describe('record type layouts (VEL-649)', () => {
  const personItems = ['status', 'owner', 'tags', 'reviewBy', 'field:role', 'updated', 'body', 'ownedRecords', 'links', 'attachments', 'history']
  const arranged = {
    sections: [
      { heading: 'Who', columns: [['field:role', 'status', 'owner'], ['tags', 'reviewBy', 'updated']] },
      { columns: [['body', 'ownedRecords', 'links', 'attachments', 'history']] },
    ],
  }

  it('gives a type with no layout of its own the default layout in the summary and the description', () => {
    expect(listRecordTypes(testRecordTypes).find((type) => type.name === 'person')?.layout).toEqual({ sections: [{ columns: [personItems] }] })
    expect(describeRecordType(testRecordTypes, 'test_note')?.layout).toEqual({
      sections: [
        {
          columns: [['status', 'owner', 'tags', 'reviewBy', 'classification', 'field:topic', 'field:pages', 'updated', 'body', 'links', 'externalRefs', 'attachments', 'history']],
        },
      ],
    })
  })

  it('accepts an empty column beside a full one', () => {
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: { sections: [{ columns: [personItems, []] }, { heading: 'Gap', columns: [[], ['history']] }] } }])).toThrow(
      /places "history" twice/u,
    )
    expect(() =>
      createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: { sections: [{ columns: [personItems.filter((item) => item !== 'history'), []] }, { heading: 'Gap', columns: [[], ['history']] }] } }]),
    ).not.toThrow()
  })

  it('accepts column widths that match the columns, and refuses ones that do not', () => {
    const build = (widths: readonly number[]) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: { sections: [{ columns: [personItems, []], widths }] } }])

    expect(build([2, 1])).not.toThrow()
    expect(listRecordTypes(createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: { sections: [{ columns: [personItems, []], widths: [1, 3] }] } }]))[0]?.layout.sections[0]?.widths).toEqual([1, 3])
    expect(build([1])).toThrow(/one width per column/u)
    expect(build([5, 1])).toThrow(InvalidRecordTypeError)
    expect(build([1, 0.5])).toThrow(InvalidRecordTypeError)
  })

  it('gives a type its declared layout in the summary and the description', () => {
    const registry = createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: arranged }])

    expect(listRecordTypes(registry)[0]?.layout).toEqual(arranged)
    expect(describeRecordType(registry, 'person')?.layout).toEqual(arranged)
  })

  it('gives every type the registry holds a layout that places each of its items once', () => {
    for (const type of listRecordTypes(FIXTURE_RECORD_TYPES)) {
      const described = describeRecordType(FIXTURE_RECORD_TYPES, type.name)
      const shape = {
        hasClassification: type.hasClassification,
        hasExternalRefs: type.externalRefs.length > 0,
        isPerson: type.name === PERSON_RECORD_TYPE,
        fieldKeys: Object.keys(z.object({ properties: z.record(z.string(), z.unknown()) }).parse(described?.fieldsSchema).properties),
      }

      expect(layoutProblem(type.layout, shape), type.name).toBeNull()
    }
  })

  it('refuses a layout with no sections, a bad column count, an empty section or a bad heading', () => {
    const build = (layout: RecordTypeDefinition['layout']) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, ...(layout === undefined ? {} : { layout }) }])

    expect(build({ sections: [] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ columns: [] }, ...arranged.sections] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ columns: [[], [], [], personItems] }] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [...arranged.sections, { columns: [[]] }] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ heading: '', columns: [personItems] }] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ heading: ' Who', columns: [personItems] }] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ heading: 'x'.repeat(101), columns: [personItems] }] })).toThrow(InvalidRecordTypeError)
    expect(build({ sections: [{ heading: 'Who', columns: [personItems] }] })).not.toThrow()
  })

  it('refuses a layout that names an unknown item, places one twice or leaves one out', () => {
    const build = (items: readonly string[]) => () => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, layout: { sections: [{ columns: [items] }] } }])

    expect(build([...personItems, 'classification'])).toThrow(/the layout names "classification"/u)
    expect(build([...personItems, 'externalRefs'])).toThrow(InvalidRecordTypeError)
    expect(build([...personItems, 'field:email'])).toThrow(InvalidRecordTypeError)
    expect(build([...personItems, 'status'])).toThrow(/places "status" twice/u)
    expect(build(personItems.filter((item) => item !== 'ownedRecords'))).toThrow(/leaves out "ownedRecords"/u)
    expect(build(personItems)).not.toThrow()
  })

  it('asks a type that is not the Person type for no owned records', () => {
    const notes = (items: readonly string[]) => () =>
      createRecordTypeRegistry([TEST_PERSON_TYPE, { ...TEST_NOTE_TYPE, layout: { sections: [{ columns: [items] }] } }], [KELPIE_PROVIDER_DECLARATION])
    const noteItems = ['status', 'owner', 'tags', 'reviewBy', 'classification', 'field:topic', 'field:pages', 'updated', 'body', 'links', 'externalRefs', 'attachments', 'history']

    expect(notes(noteItems)).not.toThrow()
    expect(notes([...noteItems, 'ownedRecords'])).toThrow(InvalidRecordTypeError)
  })
})
