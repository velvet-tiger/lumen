import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { PERSON_TYPE } from './personType.ts'
import { PROJECT_TYPE } from './projectType.ts'
import { checkFields } from './recordRules.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { INVISIBLE_CHARACTER_MESSAGE } from './textRules.ts'
import { SYSTEM_TYPE } from './systemType.ts'
import { VENDOR_TYPE } from './vendorType.ts'

/** Fields that hold an id, a time zone or a Person's name: not text a person writes. */
const NOT_FREE_TEXT = new Set(['fields.manager', 'fields.accessGrantor', 'fields.reviewer', 'fields.timezone'])

interface JsonSchema {
  readonly type?: string
  readonly format?: string
  readonly pattern?: string
  readonly enum?: unknown
  readonly $ref?: string
  readonly items?: JsonSchema
  readonly properties?: Record<string, JsonSchema>
  readonly $defs?: Record<string, JsonSchema>
}

/** A text value with a right-to-left override in its middle. */
const HIDDEN = 'Lab‮el'

interface TextFieldCase {
  readonly field: string
  readonly type: RecordTypeDefinition
  readonly fields: Record<string, unknown>
  readonly path: string
}

/**
 * One case per free-text field of every type. A new text field needs a case
 * here, or the coverage test below fails.
 */
const cases: readonly TextFieldCase[] = [
  { field: 'vendor detail', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', certifications: [{ kind: 'other', detail: HIDDEN }] }, path: 'fields.certifications.0.detail' },
  { field: 'vendor usedFor', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', usedFor: HIDDEN }, path: 'fields.usedFor' },
  { field: 'vendor paymentMethod', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', paymentMethod: HIDDEN }, path: 'fields.paymentMethod' },
  { field: 'vendor dataLocations', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', dataLocations: [HIDDEN] }, path: 'fields.dataLocations.0' },
  { field: 'vendor breachNotificationTerms', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', breachNotificationTerms: HIDDEN }, path: 'fields.breachNotificationTerms' },
  { field: 'vendor sub-processor name', type: VENDOR_TYPE, fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', subProcessors: [{ name: HIDDEN }] }, path: 'fields.subProcessors.0.name' },
  { field: 'system location region', type: SYSTEM_TYPE, fields: { locations: [{ environment: 'prod', region: HIDDEN }] }, path: 'fields.locations.0.region' },
  { field: 'system stack', type: SYSTEM_TYPE, fields: { stack: [HIDDEN] }, path: 'fields.stack.0' },
  { field: 'system personalInformation', type: SYSTEM_TYPE, fields: { personalInformation: HIDDEN }, path: 'fields.personalInformation' },
  { field: 'system retentionRule', type: SYSTEM_TYPE, fields: { retentionRule: HIDDEN }, path: 'fields.retentionRule' },
  { field: 'system accessMethod', type: SYSTEM_TYPE, fields: { accessMethod: HIDDEN }, path: 'fields.accessMethod' },
  { field: 'system backupLocation', type: SYSTEM_TYPE, fields: { backupLocation: HIDDEN }, path: 'fields.backupLocation' },
  { field: 'system backupFrequency', type: SYSTEM_TYPE, fields: { backupFrequency: HIDDEN }, path: 'fields.backupFrequency' },
  { field: 'project summary', type: PROJECT_TYPE, fields: { summary: HIDDEN }, path: 'fields.summary' },
  { field: 'project documentation label', type: PROJECT_TYPE, fields: { documentationLinks: [{ label: HIDDEN, url: 'https://example.com' }] }, path: 'fields.documentationLinks.0.label' },
  { field: 'person job title', type: PERSON_TYPE, fields: { title: HIDDEN }, path: 'fields.title' },
  { field: 'person team', type: PERSON_TYPE, fields: { team: HIDDEN }, path: 'fields.team' },
  { field: 'person location', type: PERSON_TYPE, fields: { location: HIDDEN }, path: 'fields.location' },
]

describe('free text in record fields', () => {
  for (const { field, type, fields, path } of cases) {
    it(`refuses a hidden character in the ${field} field`, () => {
      const checked = checkFields(type, fields)

      expect(checked).toMatchObject({ kind: 'invalid', issues: expect.arrayContaining([{ path, message: INVISIBLE_CHARACTER_MESSAGE }]) })
    })
  }

  it('keeps line feeds and tabs in a multiline field, such as a project summary', () => {
    const checked = checkFields(PROJECT_TYPE, { summary: 'First line\n\tsecond line' })

    expect(checked.kind).toBe('valid')
  })

  it('covers every free-text string field each type declares, so a new one cannot skip the rule', () => {
    const declared = [PROJECT_TYPE, PERSON_TYPE, VENDOR_TYPE, SYSTEM_TYPE].flatMap((type) =>
      freeTextPaths(type).map((path) => `${type.name}:${path}`),
    )
    const covered = cases.map(({ type, path }) => `${type.name}:${path.replace(/\.\d+\./u, '.N.').replace(/\.\d+$/u, '.N')}`)

    expect(declared.map((entry) => entry.replace(/\.\d+\./u, '.N.').replace(/\.\d+$/u, '.N')).sort()).toEqual([...new Set(covered)].sort())
  })
})

/** Dotted paths of the string fields a type declares as free text, with `N` for an array item. */
function freeTextPaths(type: RecordTypeDefinition): string[] {
  const root = z.toJSONSchema(type.fields, { io: 'input', unrepresentable: 'throw' }) as JsonSchema
  const found: string[] = []

  function visit(node: JsonSchema, path: string): void {
    const resolved = node.$ref === undefined ? node : (root.$defs?.[node.$ref.replace('#/$defs/', '')] ?? node)

    if (resolved.type === 'string' && resolved.format === undefined && resolved.pattern === undefined && resolved.enum === undefined) {
      if (!NOT_FREE_TEXT.has(path)) {
        found.push(path)
      }

      return
    }

    if (resolved.type === 'array' && resolved.items !== undefined) {
      visit(resolved.items, `${path}.N`)
    }

    for (const [key, child] of Object.entries(resolved.properties ?? {})) {
      visit(child, path === '' ? `fields.${key}` : `${path}.${key}`)
    }
  }

  visit(root, '')

  return found
}
