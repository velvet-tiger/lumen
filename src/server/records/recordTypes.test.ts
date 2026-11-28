import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { TEST_NOTE_TYPE, TEST_PERSON_TYPE, testRecordTypes } from '../testing/records.ts'
import { addMonths, calendarDate } from './reviewDate.ts'
import { RECORD_TYPES } from './registry.ts'
import { createRecordTypeRegistry, describeRecordType, InvalidRecordTypeError, listRecordTypes } from './recordTypes.ts'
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
      links: [{ kind: 'about', targetType: 'person' }],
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

    expect(listed.map((type) => type.name)).toEqual(['test_note', 'person'])
    expect(listed[0]).not.toHaveProperty('fields')
  })

  it('runs in production with Project and the placeholder Person (LIT-29, LIT-31)', () => {
    expect(listRecordTypes(RECORD_TYPES).map((type) => type.name)).toEqual(['project', 'person'])
  })

  it('refuses a malformed definition when it is built, not on the first write', () => {
    expect(() => createRecordTypeRegistry([TEST_PERSON_TYPE, TEST_PERSON_TYPE])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, name: 'Person' }])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, statuses: ['current', 'current'] }])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, reviewIntervalMonths: 0 }])).toThrow(InvalidRecordTypeError)
    expect(() => createRecordTypeRegistry([{ ...TEST_PERSON_TYPE, links: [{ kind: 'Owns', targetType: 'person' }] }])).toThrow(
      InvalidRecordTypeError,
    )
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
