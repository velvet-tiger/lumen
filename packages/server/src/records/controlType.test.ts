import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { TEST_PERSON_TYPE } from '../testing/records.ts'
import { CONTROL_TYPE } from './controlType.ts'
import { FRAMEWORK_TYPE } from './frameworkType.ts'
import { OBLIGATION_TYPE } from './obligationType.ts'
import { checkFields, defaultReviewDate, envelopeRefusal } from './recordRules.ts'
import { createRecordTypeRegistry, describeRecordType, TYPE_DESCRIPTION_MAX_CHARACTERS } from './recordTypes.ts'

const minimal = { appliesTo: ['acme'] } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(CONTROL_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

const registry = createRecordTypeRegistry([TEST_PERSON_TYPE, FRAMEWORK_TYPE, OBLIGATION_TYPE, CONTROL_TYPE])

describe('the Control type', () => {
  it('needs an owner, has no classification, and has the design’s statuses', () => {
    expect(CONTROL_TYPE.statuses).toEqual(['planned', 'in_place', 'needs_work', 'retired'])
    expect(envelopeRefusal(CONTROL_TYPE, { status: 'in_place', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(CONTROL_TYPE, { status: 'in_place', classification: 'internal', ownerId: 'p' })).toBe('classification_not_allowed')
    expect(envelopeRefusal(CONTROL_TYPE, { status: 'needs_work', classification: null, ownerId: 'p' })).toBeNull()
  })

  it('accepts a full record, and keeps each interval in its bounds', () => {
    const full = { ...minimal, howWeCheck: 'A yearly review.', evidenceEveryMonths: 12, warnBeforeDays: 30, reviewEveryMonths: 6 }

    expect(checkFields(CONTROL_TYPE, full)).toEqual({ kind: 'valid', fields: full })
    expect(issuesOf({})).toEqual(['fields.appliesTo'])

    for (const [key, low, high] of [
      ['warnBeforeDays', 1, 365],
      ['reviewEveryMonths', 1, 60],
      ['evidenceEveryMonths', 1, 120],
    ] as const) {
      expect(issuesOf({ ...minimal, [key]: low }), key).toBe('valid')
      expect(issuesOf({ ...minimal, [key]: high }), key).toBe('valid')
      expect(issuesOf({ ...minimal, [key]: low - 1 }), key).toEqual([`fields.${key}`])
      expect(issuesOf({ ...minimal, [key]: high + 1 }), key).toEqual([`fields.${key}`])
      expect(issuesOf({ ...minimal, [key]: 1.5 }), key).toEqual([`fields.${key}`])
    }
  })

  it('takes its review interval from "review every", 12 months when left out (decision 127)', () => {
    const now = new Date('2026-12-06T00:00:00Z')

    expect(CONTROL_TYPE.reviewIntervalField).toBe('reviewEveryMonths')
    expect(defaultReviewDate(CONTROL_TYPE, { ...minimal, reviewEveryMonths: 3 }, now)).toBe('2027-03-06')
    expect(defaultReviewDate(CONTROL_TYPE, minimal, now)).toBe('2027-12-06')
    expect(describeRecordType(registry, 'control')?.reviewIntervalField).toBe('reviewEveryMonths')
  })

  it('links to Obligations it addresses and to what carries it out, and hides retired controls', () => {
    expect(CONTROL_TYPE.links.map((link) => [link.kind, link.targetType, link.label, link.inverseLabel])).toEqual([
      ['addresses', 'obligation', 'Addresses', 'Controls'],
      ['implemented_by', 'page', 'Implemented by', 'Implements controls'],
      ['implemented_by', 'system', 'Implemented by', 'Implements controls'],
      ['implemented_by', 'vendor', 'Implemented by', 'Implements controls'],
    ])
    expect(describeRecordType(registry, 'control')).toMatchObject({ hiddenStatuses: ['retired'], listColumns: ['appliesTo'], acceptsAttachments: true })
  })

  it('has a short description, and every field shows in the generic form', () => {
    expect(CONTROL_TYPE.description.length).toBeLessThanOrEqual(TYPE_DESCRIPTION_MAX_CHARACTERS)
    const described = describeRecordType(registry, 'control')

    if (described === null) {
      throw new Error('The registry has no control type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'warnBeforeDays')).toMatchObject({ kind: 'number', integer: true })
  })
})
