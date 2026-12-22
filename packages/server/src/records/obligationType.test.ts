import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { TEST_PERSON_TYPE } from '../testing/records.ts'
import { FRAMEWORK_TYPE } from './frameworkType.ts'
import { OBLIGATION_TYPE } from './obligationType.ts'
import { checkFields, envelopeRefusal, recordCheckIssues } from './recordRules.ts'
import { createRecordTypeRegistry, describeRecordType, TYPE_DESCRIPTION_MAX_CHARACTERS } from './recordTypes.ts'

const minimal = { appliesTo: ['acme'] } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(OBLIGATION_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

const registry = createRecordTypeRegistry([TEST_PERSON_TYPE, FRAMEWORK_TYPE, OBLIGATION_TYPE])
const today = '2026-12-06'

describe('the Obligation type', () => {
  it('needs an owner, has no classification, and has the design’s statuses', () => {
    expect(OBLIGATION_TYPE.statuses).toEqual(['under_assessment', 'applies', 'not_applicable'])
    expect(envelopeRefusal(OBLIGATION_TYPE, { status: 'applies', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(OBLIGATION_TYPE, { status: 'applies', classification: 'internal', ownerId: 'p' })).toBe('classification_not_allowed')
    expect(envelopeRefusal(OBLIGATION_TYPE, { status: 'applies', classification: null, ownerId: 'p' })).toBeNull()
  })

  it('needs at least one contracting entity, and accepts a full record', () => {
    const full = {
      ...minimal,
      reference: 'A.5.19',
      group: 'Annex A.5',
      applicabilityReason: 'We buy cloud services.\nEvery one holds data.',
      sourceUrl: 'https://example.com/guidance',
    }

    expect(issuesOf(minimal)).toBe('valid')
    expect(issuesOf({})).toEqual(['fields.appliesTo'])
    expect(issuesOf({ appliesTo: ['acme', 'acme'] })).toEqual(['fields.appliesTo'])
    expect(checkFields(OBLIGATION_TYPE, full)).toEqual({ kind: 'valid', fields: full })
    expect(issuesOf({ ...minimal, reference: '   ' })).toEqual(['fields.reference'])
    expect(issuesOf({ ...minimal, group: 'g'.repeat(201) })).toEqual(['fields.group'])
    expect(issuesOf({ ...minimal, text: 'The standard’s wording' })).toEqual(['fields'])
  })

  it('needs a reason when it does not apply, and only then (decision 129)', () => {
    expect(recordCheckIssues(OBLIGATION_TYPE, { status: 'not_applicable', fields: minimal }, today)).toEqual([
      { path: 'fields.applicabilityReason', message: 'Say why it does not apply' },
    ])
    expect(recordCheckIssues(OBLIGATION_TYPE, { status: 'not_applicable', fields: { ...minimal, applicabilityReason: 'We hold no card data' } }, today)).toEqual([])
    expect(recordCheckIssues(OBLIGATION_TYPE, { status: 'applies', fields: minimal }, today)).toEqual([])
    expect(recordCheckIssues(OBLIGATION_TYPE, { status: 'under_assessment', fields: minimal }, today)).toEqual([])
  })

  it('links to its Framework with "Part of", and shows its reference, group and contracting entities', () => {
    expect(OBLIGATION_TYPE.links).toEqual([{ kind: 'part_of', targetType: 'framework', label: 'Part of', inverseLabel: 'Obligations' }])
    expect(describeRecordType(registry, 'obligation')).toMatchObject({
      listColumns: ['reference', 'group', 'appliesTo'],
      hiddenStatuses: [],
      sortableDateFields: [],
      defaultSort: 'updated',
      reviewIntervalMonths: 12,
      reviewIntervalField: null,
      acceptsAttachments: true,
    })
  })

  it('has a short description, and every field shows in the generic form', () => {
    expect(OBLIGATION_TYPE.description.length).toBeLessThanOrEqual(TYPE_DESCRIPTION_MAX_CHARACTERS)
    const described = describeRecordType(registry, 'obligation')

    if (described === null) {
      throw new Error('The registry has no obligation type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'applicabilityReason')?.kind).toBe('multiline')
  })
})
