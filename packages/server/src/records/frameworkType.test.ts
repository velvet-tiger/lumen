import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD } from './fieldWidgets.ts'
import { FRAMEWORK_TYPE } from './frameworkType.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { acceptsAttachments, createRecordTypeRegistry, describeRecordType, TYPE_DESCRIPTION_MAX_CHARACTERS } from './recordTypes.ts'
import { TEST_PERSON_TYPE } from '../testing/records.ts'

const minimal = { kind: 'standard', appliesTo: ['acme'] } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(FRAMEWORK_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

const registry = createRecordTypeRegistry([TEST_PERSON_TYPE, FRAMEWORK_TYPE])

describe('the Framework type', () => {
  it('needs an owner, has no classification, and has the design’s statuses', () => {
    expect(FRAMEWORK_TYPE.statuses).toEqual(['considering', 'in_scope', 'retired'])
    expect(envelopeRefusal(FRAMEWORK_TYPE, { status: 'in_scope', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(FRAMEWORK_TYPE, { status: 'in_scope', classification: 'internal', ownerId: 'p' })).toBe('classification_not_allowed')
    expect(envelopeRefusal(FRAMEWORK_TYPE, { status: 'considering', classification: null, ownerId: 'p' })).toBeNull()
    expect(acceptsAttachments(FRAMEWORK_TYPE)).toBe(true)
  })

  it('needs a kind and at least one contracting entity', () => {
    expect(issuesOf(minimal)).toBe('valid')
    expect(issuesOf({ appliesTo: ['acme'] })).toEqual(['fields.kind'])
    expect(issuesOf({ kind: 'standard' })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'standard', appliesTo: [] })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'regulation', appliesTo: ['acme'] })).toEqual(['fields.kind'])
  })

  it('accepts a full record, and refuses an unknown field, blank text and an address that is not a web address', () => {
    const full = { ...minimal, edition: '2022', issuingBody: 'A standards body', sourceUrl: 'https://example.com/standard', targetDate: '2027-06-30' }

    expect(checkFields(FRAMEWORK_TYPE, full)).toEqual({ kind: 'valid', fields: full })
    expect(issuesOf({ ...minimal, scope: 'all' })).toEqual(['fields'])
    expect(issuesOf({ ...minimal, edition: '  ' })).toEqual(['fields.edition'])
    expect(issuesOf({ ...minimal, sourceUrl: 'javascript:alert(1)' })).toEqual(['fields.sourceUrl'])
    expect(new Set(issuesOf({ ...minimal, targetDate: 'next June' }))).toEqual(new Set(['fields.targetDate']))
  })

  it('lists by last update, can sort on the target date, and hides retired frameworks', () => {
    expect(describeRecordType(registry, 'framework')).toMatchObject({
      sortableDateFields: ['targetDate'],
      defaultSort: 'updated',
      listColumns: ['kind', 'appliesTo', 'targetDate'],
      hiddenStatuses: ['retired'],
      hasClassification: false,
      ownerRequired: true,
      reviewIntervalMonths: 12,
      reviewIntervalField: null,
      links: [],
    })
  })

  it('has a short description that names no law or standard', () => {
    expect(FRAMEWORK_TYPE.description.length).toBeLessThanOrEqual(TYPE_DESCRIPTION_MAX_CHARACTERS)
    expect(FRAMEWORK_TYPE.description).not.toMatch(/ISO|Privacy Act|APP|Literad|Nextrad/u)
  })

  it('describes every field in a shape the generic form can show, with a contracting entity picker', () => {
    const described = describeRecordType(registry, 'framework')

    if (described === null) {
      throw new Error('The registry has no framework type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'appliesTo')?.kind).toBe('contractingEntities')
    expect(described.fieldsSchema).toMatchObject({ properties: { appliesTo: { items: { [CONTRACTING_ENTITY_PICKER_KEYWORD]: true } } } })
  })
})
