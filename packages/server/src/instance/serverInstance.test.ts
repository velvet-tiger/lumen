import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { PERSON_TYPE } from '../records/personType.ts'
import { VENDOR_TYPE } from '../records/vendorType.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { InvalidInstanceError } from './invalidInstance.ts'
import { checkServerInstance } from './serverInstance.ts'
import type { ServerInstance } from './serverInstance.ts'

/** The fixture instance with some parts replaced by values the types would refuse, as a bad edit or untyped code could pass. */
function withParts(parts: Readonly<Record<string, unknown>>): ServerInstance {
  return Object.assign({}, fixtureInstance, parts)
}

function refusalOf(parts: Readonly<Record<string, unknown>>): string {
  try {
    checkServerInstance(withParts(parts))
  } catch (error: unknown) {
    if (error instanceof InvalidInstanceError) {
      return error.message
    }

    throw error
  }

  throw new Error('The instance was accepted.')
}

describe('checkServerInstance', () => {
  it('returns the checked parts, with the record types in a registry that knows the external reference providers', () => {
    const vendor = { ...VENDOR_TYPE, externalRefs: [{ provider: 'kelpie', objectType: 'company', label: 'Kelpie company' }] }
    const checked = checkServerInstance(withParts({ recordTypes: fixtureInstance.recordTypes.map((type) => (type.name === 'vendor' ? vendor : type)) }))

    expect(checked.settings).toEqual(fixtureInstance.settings)
    expect(checked.sections).toEqual(fixtureInstance.sections)
    expect(checked.migrationsFolder).toBe(fixtureInstance.migrationsFolder)
    expect(checked.recordTypes.types.map((type) => type.name)).toEqual(fixtureInstance.recordTypes.map((type) => type.name))
    expect(checked.recordTypes.find('vendor')).toBe(vendor)
  })

  it('names every bad record type, not only the first', () => {
    const message = refusalOf({
      recordTypes: fixtureInstance.recordTypes.map((type) => {
        if (type.name === 'vendor') {
          return { ...type, reviewIntervalMonths: 0 }
        }

        return type.name === 'project' ? { ...type, externalRefs: [{ provider: 'nowhere', objectType: 'deal', label: 'Deal' }] } : type
      }),
    })

    expect(message).toContain("The instance's record types are invalid")
    expect(message).toContain('Record type "vendor": the review interval must be a whole number of months')
    expect(message).toContain('Record type "project": the external reference provider "nowhere" is not registered')
  })

  it('names a record type declared twice', () => {
    expect(refusalOf({ recordTypes: [...fixtureInstance.recordTypes, PERSON_TYPE] })).toContain('Record type "person" is declared twice')
  })

  it('names a field a record type leaves out', () => {
    const { description: _description, ...undescribed } = PERSON_TYPE

    expect(refusalOf({ recordTypes: [undescribed] })).toContain('0.description is not set')
  })

  it.each([
    ['a link with no kind', { links: [{ targetType: 'vendor', label: 'For', inverseLabel: 'Has' }] }, '0.links.0.kind is not set'],
    ['a layout with no sections', { layout: {} }, '0.layout.sections is not set'],
    ['a layout section with no columns', { layout: { sections: [{}] } }, '0.layout.sections.0.columns is not set'],
    ['editor-only statuses that are not a list', { editorOnlyStatuses: 7 }, '0.editorOnlyStatuses has the wrong type'],
    ['hidden statuses that are not a list', { hiddenStatuses: 'ended' }, '0.hiddenStatuses has the wrong type'],
    ['sortable date fields that are not a list', { sortableDateFields: {} }, '0.sortableDateFields has the wrong type'],
    ['list columns that are not a list', { listColumns: {} }, '0.listColumns has the wrong type'],
    ['a default sort that is not text', { defaultSort: 7 }, '0.defaultSort has the wrong type'],
    ['an external reference with no label', { externalRefs: [{ provider: 'kelpie', objectType: 'company' }] }, '0.externalRefs.0.label is not set'],
    ['no fields schema', { fields: undefined }, 'Record type "person": its fields schema cannot be described as JSON Schema'],
  ])('names the field for %s', (_case, parts, message) => {
    expect(refusalOf({ recordTypes: [Object.assign({}, PERSON_TYPE, parts)] })).toContain(message)
  })

  it('refuses an instance that does not register Person', () => {
    expect(refusalOf({ recordTypes: fixtureInstance.recordTypes.filter((type) => type.name !== 'person') })).toContain(
      `The instance's record types are invalid: "person" is not registered, and every owner is a Person.`,
    )
  })

  it.each([
    ['is not set', undefined],
    ['has the wrong type', null],
    ['has the wrong type', 'instance'],
  ])('says the instance %s when given %s', (message, declared) => {
    const check: (value: unknown) => unknown = (value) => Reflect.apply(checkServerInstance, undefined, [value])

    expect(() => check(declared)).toThrow(new InvalidInstanceError(`The instance is invalid: it ${message}.`))
  })

  it('refuses record types that are not set', () => {
    expect(refusalOf({ recordTypes: undefined })).toContain("The instance's record types are invalid: is not set.")
  })

  it('refuses a section that lists a type the instance does not register', () => {
    expect(refusalOf({ recordTypes: fixtureInstance.recordTypes.filter((type) => type.name !== 'evidence') })).toContain(
      'names a record type the instance does not register: "evidence"',
    )
  })

  it.each([['a relative path', 'db/migrations'], ['null', null]])('refuses %s as the migrations folder', (_case, migrationsFolder) => {
    expect(refusalOf({ migrationsFolder })).toBe("The instance's migrationsFolder is invalid: it must be an absolute path.")
  })

  it('accepts an instance with no migrations folder, as one with no tables', () => {
    const { migrationsFolder: _left, ...rest } = fixtureInstance

    expect(checkServerInstance(rest).migrationsFolder).toBeNull()
  })

  it('accepts a folder with no journal only when it may be new, and never one that has lost its journal', () => {
    const folder = mkdtempSync(join(tmpdir(), 'lumen-journal-'))
    const missing = join(folder, 'migrations')
    const allow = { allowNewMigrationsFolder: true }

    try {
      expect(checkServerInstance(withParts({ migrationsFolder: missing }), allow).migrationsFolder).toBe(missing)
      expect(checkServerInstance(withParts({ migrationsFolder: folder }), allow).migrationsFolder).toBe(folder)

      writeFileSync(join(folder, '0000_one.sql'), 'select 1;')
      expect(() => checkServerInstance(withParts({ migrationsFolder: folder }), allow)).toThrow(/no readable journal/u)

      mkdirSync(join(missing, 'meta'), { recursive: true })
      writeFileSync(join(missing, 'meta', '_journal.json'), 'not json')
      expect(() => checkServerInstance(withParts({ migrationsFolder: missing }), allow)).toThrow(/no readable journal/u)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it.each([
    ['does not exist', null],
    ['has a journal that is not JSON', 'not json'],
    ['has a journal of another shape', '{"entries":"none"}'],
  ])('refuses a migrations folder that %s, and names the journal', (_case, journal) => {
    const folder = mkdtempSync(join(tmpdir(), 'lumen-journal-'))
    const migrationsFolder = join(folder, 'migrations')

    try {
      if (journal !== null) {
        mkdirSync(join(migrationsFolder, 'meta'), { recursive: true })
        writeFileSync(join(migrationsFolder, 'meta', '_journal.json'), journal)
      }

      expect(refusalOf({ migrationsFolder })).toBe(`The instance's migrationsFolder is invalid: it has no readable journal at ${join(migrationsFolder, 'meta', '_journal.json')}.`)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('names every part that is wrong at once, and no file, because core does not know where an instance keeps its values', () => {
    const message = refusalOf({
      settings: { ...fixtureInstance.settings, seedWorkspaces: [], starterTags: [7] },
      recordTypes: [{ ...PERSON_TYPE, statuses: [] }],
      sections: { ...fixtureInstance.sections, landingSection: 'nowhere' },
      migrationsFolder: '',
    })

    expect(message).toContain('seedWorkspaces is empty; starterTags.0 has the wrong type')
    expect(message).toContain('Record type "person": the statuses must be at least one')
    expect(message).toContain('landingSection must be the slug of one of the sections')
    expect(message).toContain('migrationsFolder is invalid')
    expect(message).not.toContain('src/')
  })
})
