import { describe, expect, it } from 'vitest'

import { PERSON_TYPE } from './personType.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType, PERSON_RECORD_TYPE } from './recordTypes.ts'
import { RECORD_TYPES } from './registry.ts'

describe('the placeholder Person type', () => {
  it('is the type every owner must have, needs no owner itself and has no classification', () => {
    expect(PERSON_TYPE.name).toBe(PERSON_RECORD_TYPE)
    expect(envelopeRefusal(PERSON_TYPE, { status: 'active', classification: null, ownerId: null })).toBeNull()
    expect(envelopeRefusal(PERSON_TYPE, { status: 'left', classification: 'internal', ownerId: null })).toBe('classification_not_allowed')
    expect(envelopeRefusal(PERSON_TYPE, { status: 'current', classification: null, ownerId: null })).toBe('invalid_status')
  })

  it('needs a work email and nothing else', () => {
    expect(checkFields(PERSON_TYPE, { email: 'alex@example.com' })).toEqual({ kind: 'valid', fields: { email: 'alex@example.com' } })
    expect(checkFields(PERSON_TYPE, {})).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.email' }] })
    expect(checkFields(PERSON_TYPE, { email: 'not an address' })).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.email' }] })
    // Anything else, such as HR data, is refused rather than stored.
    expect(checkFields(PERSON_TYPE, { email: 'alex@example.com', salary: 1 })).toMatchObject({ kind: 'invalid' })
  })

  it('is in the production registry', () => {
    expect(describeRecordType(RECORD_TYPES, PERSON_RECORD_TYPE)?.fieldsSchema).toMatchObject({
      properties: { email: { type: 'string', format: 'email', title: 'Work email' } },
      required: ['email'],
    })
  })
})
