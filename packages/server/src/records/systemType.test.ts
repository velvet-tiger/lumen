import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { PERSON_PICKER_KEYWORD } from './fieldWidgets.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType } from './recordTypes.ts'
import { SYSTEM_LOCATIONS_MAX, SYSTEM_STACK_MAX, SYSTEM_TYPE } from './systemType.ts'

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(SYSTEM_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

describe('the System type', () => {
  it('needs an owner and a classification, and has the plan’s statuses', () => {
    expect(SYSTEM_TYPE.statuses).toEqual(['planned', 'building', 'live', 'deprecated', 'retired'])
    expect(envelopeRefusal(SYSTEM_TYPE, { status: 'live', classification: 'internal', ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(SYSTEM_TYPE, { status: 'live', classification: null, ownerId: 'p' })).toBe('classification_required')
    expect(envelopeRefusal(SYSTEM_TYPE, { status: 'active', classification: 'internal', ownerId: 'p' })).toBe('invalid_status')
    expect(envelopeRefusal(SYSTEM_TYPE, { status: 'building', classification: 'health_information', ownerId: 'p' })).toBeNull()
  })

  it('needs no fields, so a system can be recorded before its details are known', () => {
    expect(issuesOf({})).toBe('valid')
  })

  it('accepts a full record, trimming its text', () => {
    const full = {
      kind: 'service',
      stack: ['TypeScript', '  Node  '],
      locations: [
        { environment: 'prod', region: 'Sydney', url: 'https://app.example.com', repositoryUrl: 'https://github.com/example/app' },
        { environment: 'staging' },
      ],
      personalInformation: 'Names and email addresses of staff.',
      retentionRule: 'Deleted 7 years after the last change.',
      accessGrantor: 'person-1',
      accessMethod: 'Google group "app-admins"',
      backupLocation: 'The hosting provider’s snapshots',
      backupFrequency: 'Daily',
      lastRestoreTestedOn: '2026-10-01',
    }

    expect(checkFields(SYSTEM_TYPE, full)).toEqual({ kind: 'valid', fields: { ...full, stack: ['TypeScript', 'Node'] } })
  })

  it('refuses an unknown field, a bad kind or environment, and addresses that are not web addresses', () => {
    expect(issuesOf({ password: 'hunter2' })).toEqual(['fields'])
    expect(issuesOf({ kind: 'mainframe' })).toEqual(['fields.kind'])
    expect(issuesOf({ locations: [{ environment: 'production' }] })).toEqual(['fields.locations.0.environment'])
    expect(issuesOf({ locations: [{ region: 'Sydney' }] })).toEqual(['fields.locations.0.environment'])
    expect(issuesOf({ locations: [{ environment: 'prod', url: 'javascript:alert(1)' }] })).toEqual(['fields.locations.0.url'])
    expect(issuesOf({ locations: [{ environment: 'dev', repositoryUrl: 'git@github.com:example/app.git' }] })).toEqual(['fields.locations.0.repositoryUrl'])
    expect(issuesOf({ locations: [{ environment: 'dev', secret: 'x' }] })).toEqual(['fields.locations.0'])
    expect(issuesOf({ stack: [' '] })).toEqual(['fields.stack.0'])
    expect(new Set(issuesOf({ lastRestoreTestedOn: '1 October 2026' }))).toEqual(new Set(['fields.lastRestoreTestedOn']))
  })

  it('accepts plain http and https addresses, and refuses one with sign-in details', () => {
    expect(issuesOf({ locations: [{ environment: 'dev', url: 'http://localhost:5173', repositoryUrl: 'https://github.com/example/app' }] })).toBe('valid')

    for (const address of ['https://user:pass@example.com', 'https://ghp_x@github.com/example/app', 'https://x-access-token:ghp_abc@github.com/org/repo']) {
      expect(issuesOf({ locations: [{ environment: 'prod', url: address }] }), address).toEqual(['fields.locations.0.url'])
      expect(checkFields(SYSTEM_TYPE, { locations: [{ environment: 'prod', repositoryUrl: address }] }), address).toMatchObject({
        kind: 'invalid',
        issues: [{ path: 'fields.locations.0.repositoryUrl', message: 'Leave sign-in details out of the address' }],
      })
    }
  })

  it('refuses optional text that is only spaces, rather than storing it empty', () => {
    for (const key of ['personalInformation', 'retentionRule', 'accessMethod', 'backupLocation', 'backupFrequency']) {
      expect(issuesOf({ [key]: '   ' }), key).toEqual([`fields.${key}`])
    }

    expect(issuesOf({ locations: [{ environment: 'prod', region: '  ' }] })).toEqual(['fields.locations.0.region'])
  })

  it('caps the stack and the locations', () => {
    expect(issuesOf({ stack: Array.from({ length: SYSTEM_STACK_MAX }, (_, index) => `Tool ${index}`) })).toBe('valid')
    expect(issuesOf({ stack: Array.from({ length: SYSTEM_STACK_MAX + 1 }, (_, index) => `Tool ${index}`) })).toEqual(['fields.stack'])
    expect(issuesOf({ stack: ['a'.repeat(201)] })).toEqual(['fields.stack.0'])
    expect(issuesOf({ locations: Array.from({ length: SYSTEM_LOCATIONS_MAX + 1 }, () => ({ environment: 'dev' })) })).toEqual(['fields.locations'])
  })

  it('lists by last update, can sort on the restore test date, shows the kind and hides retired systems', () => {
    expect(describeRecordType(FIXTURE_RECORD_TYPES, 'system')).toMatchObject({
      sortableDateFields: ['lastRestoreTestedOn'],
      defaultSort: 'updated',
      listColumns: ['kind'],
      hiddenStatuses: ['retired'],
      hasClassification: true,
      fixedClassification: null,
      ownerRequired: true,
      reviewIntervalMonths: 12,
    })
  })

  it('declares its links to Projects, Vendors, other Systems and runbook Pages', () => {
    expect(SYSTEM_TYPE.links.map((link) => [link.kind, link.targetType, link.label, link.inverseLabel])).toEqual([
      ['belongs_to', 'project', 'Belongs to', 'Systems'],
      ['hosted_on', 'vendor', 'Hosted on', 'Hosts'],
      ['depends_on', 'system', 'Depends on', 'Systems that depend on it'],
      ['depends_on', 'vendor', 'Depends on', 'Systems that depend on it'],
      ['runbook', 'page', 'Runbooks', 'Runbook for'],
    ])
  })

  it('describes every field in a shape the generic form can show, with a Person picker for the access grantor', () => {
    const described = describeRecordType(FIXTURE_RECORD_TYPES, 'system')

    if (described === null) {
      throw new Error('The production registry has no system type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'accessGrantor')?.kind).toBe('person')
    expect(controls.find((control) => control.key === 'locations')?.kind).toBe('rows')
    expect(described.fieldsSchema).not.toHaveProperty('required')
    expect(described.fieldsSchema).toMatchObject({
      additionalProperties: false,
      properties: { accessGrantor: { [PERSON_PICKER_KEYWORD]: true }, lastRestoreTestedOn: { type: 'string', format: 'date' } },
    })
  })
})
