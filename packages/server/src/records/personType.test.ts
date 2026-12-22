import { describe, expect, it } from 'vitest'

import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { isTimeZoneName, PERSON_TYPE } from './personType.ts'
import { managerChainReaches } from './personRules.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType, PERSON_RECORD_TYPE } from './recordTypes.ts'

const envelope = { status: 'active', classification: 'personal_information', ownerId: null } as const

describe('the Person type', () => {
  it('is the type every owner must have, needs no owner itself, and is always personal information', () => {
    expect(PERSON_TYPE.name).toBe(PERSON_RECORD_TYPE)
    expect(envelopeRefusal(PERSON_TYPE, envelope)).toBeNull()
    expect(envelopeRefusal(PERSON_TYPE, { ...envelope, status: 'left' })).toBeNull()
    expect(envelopeRefusal(PERSON_TYPE, { ...envelope, classification: null })).toBe('classification_required')
    expect(envelopeRefusal(PERSON_TYPE, { ...envelope, classification: 'internal' })).toBe('classification_fixed')
    expect(envelopeRefusal(PERSON_TYPE, { ...envelope, status: 'current' })).toBe('invalid_status')
  })

  it('needs a work email, and keeps it in lower case', () => {
    expect(checkFields(PERSON_TYPE, { email: 'Alex@Example.com' })).toEqual({ kind: 'valid', fields: { email: 'alex@example.com' } })
    expect(checkFields(PERSON_TYPE, {})).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.email' }] })
    expect(checkFields(PERSON_TYPE, { email: 'not an address' })).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.email' }] })
  })

  it('takes every field the directory needs', () => {
    const full = {
      email: 'alex@example.com',
      title: 'Engineer',
      team: 'Platform',
      manager: 'a-person-id',
      employment: 'contractor',
      startDate: '2025-02-01',
      endDate: '2026-02-01',
      location: 'Sydney',
      timezone: 'Australia/Sydney',
    }

    expect(checkFields(PERSON_TYPE, full)).toEqual({ kind: 'valid', fields: full })
  })

  it('refuses HR data, an unknown employment, a bad time zone, a capabilities field and an end before the start', () => {
    const base = { email: 'alex@example.com' }
    const path = (fields: Record<string, unknown>) => {
      const checked = checkFields(PERSON_TYPE, { ...base, ...fields })
      return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
    }

    for (const hr of ['salary', 'leave', 'homeAddress', 'emergencyContact', 'performance', 'health']) {
      expect(checkFields(PERSON_TYPE, { ...base, [hr]: 'x' })).toMatchObject({ kind: 'invalid' })
    }

    expect(path({ employment: 'intern' })).toEqual(['fields.employment'])
    expect(path({ timezone: 'Mars/Olympus' })).toEqual(['fields.timezone'])
    // What a Person can be asked about is their tags now, on the envelope (decision 39), so the old field is refused.
    expect(checkFields(PERSON_TYPE, { ...base, capabilities: ['Postgres'] })).toMatchObject({ kind: 'invalid' })
    expect(path({ startDate: '2026-02-01', endDate: '2026-01-31' })).toEqual(['fields.endDate'])
    expect(path({ startDate: '2026-02-01', endDate: '2026-02-01' })).toBe('valid')
  })

  it('refuses a title, team or location of only spaces, rather than storing it empty', () => {
    for (const key of ['title', 'team', 'location']) {
      expect(checkFields(PERSON_TYPE, { email: 'alex@example.com', [key]: '   ' }), key).toMatchObject({
        kind: 'invalid',
        issues: [{ path: `fields.${key}` }],
      })
    }
  })

  it('knows time zone names', () => {
    expect(isTimeZoneName('Australia/Sydney')).toBe(true)
    expect(isTimeZoneName('UTC')).toBe(true)
    // Current names that some Node versions give back in their old form.
    for (const name of ['Asia/Kolkata', 'Europe/Kyiv', 'Asia/Ho_Chi_Minh', 'Etc/UTC', 'Etc/GMT+10', 'America/Argentina/Buenos_Aires']) {
      expect(isTimeZoneName(name), name).toBe(true)
    }
    expect(isTimeZoneName('Nowhere/Special')).toBe(false)
    // Intl accepts these, but they are not the names it gives back.
    expect(isTimeZoneName('australia/sydney')).toBe(false)
    expect(isTimeZoneName('+10:00')).toBe(false)
  })

  it('is in the production registry, with a Person picker for the manager', () => {
    const described = describeRecordType(FIXTURE_RECORD_TYPES, PERSON_RECORD_TYPE)

    expect(described).toMatchObject({ hasClassification: true, fixedClassification: 'personal_information', ownerRequired: false })
    expect(described?.fieldsSchema).toMatchObject({
      properties: {
        email: { type: 'string', format: 'email', title: 'Work email' },
        manager: { type: 'string', 'x-lumen-person': true },
        startDate: { type: 'string', format: 'date' },
        employment: { enum: ['employee', 'contractor', 'advisor'] },
      },
      required: ['email'],
    })
    expect(described?.fieldsSchema).not.toHaveProperty('properties.capabilities')
  })
})

describe('the manager chain', () => {
  const managers = new Map<string, string | null>([
    ['ceo', null],
    ['lead', 'ceo'],
    ['dev', 'lead'],
    ['loop-a', 'loop-b'],
    ['loop-b', 'loop-a'],
  ])

  it('reaches every manager above a Person, and no one below', () => {
    expect(managerChainReaches(managers, 'dev', 'ceo')).toBe(true)
    expect(managerChainReaches(managers, 'dev', 'dev')).toBe(true)
    expect(managerChainReaches(managers, 'ceo', 'dev')).toBe(false)
  })

  it('stops on a loop that does not reach the target', () => {
    expect(managerChainReaches(managers, 'loop-a', 'ceo')).toBe(false)
  })
})
