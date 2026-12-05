import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../web/records/fieldControls.ts'
import { TEST_PERSON_TYPE } from '../testing/records.ts'
import { CONTROL_TYPE } from './controlType.ts'
import { EVIDENCE_TYPE } from './evidenceType.ts'
import { FRAMEWORK_TYPE } from './frameworkType.ts'
import { OBLIGATION_TYPE } from './obligationType.ts'
import { checkFields, envelopeRefusal, recordCheckIssues } from './recordRules.ts'
import { createRecordTypeRegistry, describeRecordType, TYPE_DESCRIPTION_MAX_CHARACTERS } from './recordTypes.ts'

const minimal = { collectedOn: '2026-10-01', expiresOn: '2027-09-30' } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(EVIDENCE_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

const registry = createRecordTypeRegistry([TEST_PERSON_TYPE, FRAMEWORK_TYPE, OBLIGATION_TYPE, CONTROL_TYPE, EVIDENCE_TYPE])

describe('the Evidence type', () => {
  it('needs an owner, has no classification, and is current or superseded', () => {
    expect(EVIDENCE_TYPE.statuses).toEqual(['current', 'superseded'])
    expect(envelopeRefusal(EVIDENCE_TYPE, { status: 'current', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(EVIDENCE_TYPE, { status: 'current', classification: 'internal', ownerId: 'p' })).toBe('classification_not_allowed')
    expect(envelopeRefusal(EVIDENCE_TYPE, { status: 'expired', classification: null, ownerId: 'p' })).toBe('invalid_status')
  })

  it('needs both dates, and accepts a full record', () => {
    const full = { ...minimal, kind: 'report', periodStart: '2026-07-01', periodEnd: '2026-09-30', sourceUrl: 'https://example.com/report' }

    expect(issuesOf(minimal)).toBe('valid')
    expect(checkFields(EVIDENCE_TYPE, full)).toEqual({ kind: 'valid', fields: full })
    expect(issuesOf({ expiresOn: '2027-09-30' })).toEqual(['fields.collectedOn'])
    expect(issuesOf({ collectedOn: '2026-10-01' })).toEqual(['fields.expiresOn'])
    expect(issuesOf({ ...minimal, kind: 'password' })).toEqual(['fields.kind'])
    expect(issuesOf({ ...minimal, secret: 'x' })).toEqual(['fields'])
  })

  it('refuses an expiry before the collection date and a period that ends before it starts', () => {
    expect(issuesOf({ collectedOn: '2026-10-01', expiresOn: '2026-09-30' })).toEqual(['fields.expiresOn'])
    expect(issuesOf({ collectedOn: '2026-10-01', expiresOn: '2026-10-01' })).toBe('valid')
    expect(issuesOf({ ...minimal, periodStart: '2026-09-30', periodEnd: '2026-07-01' })).toEqual(['fields.periodEnd'])
    expect(issuesOf({ ...minimal, periodStart: '2026-07-01', periodEnd: '2026-07-01' })).toBe('valid')
  })

  it('refuses a collection date after today (decision 129)', () => {
    expect(recordCheckIssues(EVIDENCE_TYPE, { status: 'current', fields: { collectedOn: '2026-12-07', expiresOn: '2027-01-01' } }, '2026-12-06')).toEqual([
      { path: 'fields.collectedOn', message: 'The collection date cannot be in the future' },
    ])
    expect(recordCheckIssues(EVIDENCE_TYPE, { status: 'current', fields: { collectedOn: '2026-12-06', expiresOn: '2027-01-01' } }, '2026-12-06')).toEqual([])
  })

  it('opens soonest expiry first, shows both dates, hides superseded evidence, and links to Controls and sources', () => {
    expect(describeRecordType(registry, 'evidence')).toMatchObject({
      sortableDateFields: ['expiresOn', 'collectedOn'],
      defaultSort: 'field:expiresOn',
      listColumns: ['collectedOn', 'expiresOn'],
      hiddenStatuses: ['superseded'],
      acceptsAttachments: true,
      reviewIntervalMonths: 12,
    })
    expect(EVIDENCE_TYPE.links.map((link) => [link.kind, link.targetType, link.label, link.inverseLabel])).toEqual([
      ['supports', 'control', 'Supports', 'Evidence'],
      ['taken_from', 'system', 'Taken from', 'Evidence'],
      ['taken_from', 'vendor', 'Taken from', 'Evidence'],
      ['taken_from', 'page', 'Taken from', 'Evidence'],
    ])
  })

  it('says in its description that it never holds secrets or credentials, and stays short', () => {
    expect(EVIDENCE_TYPE.description).toMatch(/never holds secrets, credentials/iu)
    expect(EVIDENCE_TYPE.description.length).toBeLessThanOrEqual(TYPE_DESCRIPTION_MAX_CHARACTERS)
  })

  it('describes every field in a shape the generic form can show', () => {
    const described = describeRecordType(registry, 'evidence')

    if (described === null) {
      throw new Error('The registry has no evidence type')
    }

    expect(fieldControls(described.fieldsSchema).filter((control) => control.kind === 'unsupported')).toEqual([])
  })
})
