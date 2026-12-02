import { describe, expect, it } from 'vitest'

import { serverInstance } from '../../instance/server/settings.ts'
import { fieldControls } from '../../web/records/fieldControls.ts'
import { PAGE_TYPE } from './pageType.ts'
import { bodyMissing, checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType } from './recordTypes.ts'
import { RECORD_TYPES } from './registry.ts'

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(PAGE_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

describe('the Page type', () => {
  it('needs an owner and a classification, and is a draft or published', () => {
    expect(PAGE_TYPE.statuses).toEqual(['draft', 'published'])
    expect(envelopeRefusal(PAGE_TYPE, { status: 'published', classification: 'internal', ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(PAGE_TYPE, { status: 'published', classification: null, ownerId: 'p' })).toBe('classification_required')
    expect(envelopeRefusal(PAGE_TYPE, { status: 'archived', classification: 'internal', ownerId: 'p' })).toBe('invalid_status')
    expect(envelopeRefusal(PAGE_TYPE, { status: 'draft', classification: 'none', ownerId: 'p' })).toBeNull()
  })

  it('keeps drafts from viewers, and needs a body', () => {
    expect(PAGE_TYPE.editorOnlyStatuses).toEqual(['draft'])
    expect(bodyMissing(PAGE_TYPE, '')).toBe(true)
    expect(bodyMissing(PAGE_TYPE, ' \n\t ')).toBe(true)
    expect(bodyMissing(PAGE_TYPE, '# Leave')).toBe(false)
  })

  it('needs no fields, and takes a kind', () => {
    expect(issuesOf({})).toBe('valid')
    expect(issuesOf({ kind: 'guide' })).toBe('valid')
    expect(issuesOf({ kind: 'memo' })).toEqual(['fields.kind'])
    expect(issuesOf({ secret: 'x' })).toEqual(['fields'])
  })

  it('needs a policy to say which entity it applies to, and nothing else to say so', () => {
    expect(issuesOf({ kind: 'policy' })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'policy', appliesTo: serverInstance.contractingEntities.values[0] })).toBe('valid')
    expect(issuesOf({ kind: 'policy', appliesTo: 'parent' })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'guide', appliesTo: serverInstance.contractingEntities.values[0] })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ appliesTo: serverInstance.contractingEntities.values[0] })).toEqual(['fields.appliesTo'])
  })

  it('links to related pages, and is about projects, systems and vendors', () => {
    expect(PAGE_TYPE.links.map((link) => [link.kind, link.targetType])).toEqual([
      ['related', 'page'],
      ['about', 'project'],
      ['about', 'system'],
      ['about', 'vendor'],
    ])
    // A System's runbook link now has a type at its far end.
    expect(RECORD_TYPES.find('system')?.links.find((link) => link.kind === 'runbook')?.targetType).toBe(RECORD_TYPES.find('page')?.name)
  })

  it('takes the entities a policy applies to, and their help text, from the instance', () => {
    expect(describeRecordType(RECORD_TYPES, 'page')?.fieldsSchema).toMatchObject({
      properties: {
        appliesTo: { enum: [...serverInstance.contractingEntities.values], description: serverInstance.contractingEntities.pageFieldDescription },
      },
    })
  })

  it('shows its fields in the generic form, kind first, and lists its kind', () => {
    const described = describeRecordType(RECORD_TYPES, 'page')
    const controls = fieldControls(described?.fieldsSchema ?? {})

    expect(controls.map((control) => [control.key, control.kind])).toEqual([
      ['kind', 'select'],
      ['appliesTo', 'select'],
    ])
    expect(described).toMatchObject({ listColumns: ['kind'], bodyRequired: true, ownerRequired: true, hasClassification: true })
  })
})
