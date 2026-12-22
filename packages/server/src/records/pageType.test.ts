import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD } from './fieldWidgets.ts'
import { PAGE_TYPE } from './pageType.ts'
import { bodyMissing, checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType } from './recordTypes.ts'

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

  it('needs a policy to say which entities it applies to, and nothing else to say so', () => {
    expect(issuesOf({ kind: 'policy' })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'policy', appliesTo: ['acme'] })).toBe('valid')
    expect(issuesOf({ kind: 'policy', appliesTo: ['acme', 'acme_labs'] })).toBe('valid')
    expect(issuesOf({ kind: 'policy', appliesTo: [] })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'policy', appliesTo: ['acme', 'acme'] })).toEqual(['fields.appliesTo'])
    // The single value a policy held before ADR-0025.
    expect(issuesOf({ kind: 'policy', appliesTo: 'acme' })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ kind: 'guide', appliesTo: ['acme'] })).toEqual(['fields.appliesTo'])
    expect(issuesOf({ appliesTo: ['acme'] })).toEqual(['fields.appliesTo'])
  })

  it('links to related pages, and is about projects, systems and vendors', () => {
    expect(PAGE_TYPE.links.map((link) => [link.kind, link.targetType])).toEqual([
      ['related', 'page'],
      ['about', 'project'],
      ['about', 'system'],
      ['about', 'vendor'],
    ])
    // A System's runbook link now has a type at its far end.
    expect(FIXTURE_RECORD_TYPES.find('system')?.links.find((link) => link.kind === 'runbook')?.targetType).toBe(FIXTURE_RECORD_TYPES.find('page')?.name)
  })

  it('marks the entities a policy applies to as keys from the managed list, with help text that names no company', () => {
    expect(describeRecordType(FIXTURE_RECORD_TYPES, 'page')?.fieldsSchema).toMatchObject({
      properties: {
        appliesTo: {
          type: 'array',
          description: 'For a policy: the legal entities it binds. Choose each one it does.',
          items: { type: 'string', [CONTRACTING_ENTITY_PICKER_KEYWORD]: true },
        },
      },
    })
  })

  it('shows its fields in the generic form, kind first, and lists its kind', () => {
    const described = describeRecordType(FIXTURE_RECORD_TYPES, 'page')
    const controls = fieldControls(described?.fieldsSchema ?? {})

    expect(controls.map((control) => [control.key, control.kind])).toEqual([
      ['kind', 'select'],
      ['appliesTo', 'contractingEntities'],
    ])
    expect(described).toMatchObject({ listColumns: ['kind'], bodyRequired: true, ownerRequired: true, hasClassification: true })
  })
})
