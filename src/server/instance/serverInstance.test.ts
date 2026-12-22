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

  it('refuses record types that are not set', () => {
    expect(refusalOf({ recordTypes: undefined })).toContain("The instance's record types are invalid: is not set.")
  })

  it('refuses a section that lists a type the instance does not register', () => {
    expect(refusalOf({ recordTypes: fixtureInstance.recordTypes.filter((type) => type.name !== 'evidence') })).toContain(
      'names a record type the instance does not register: "evidence"',
    )
  })

  it.each([['a relative path', 'db/migrations'], ['no path', undefined]])('refuses %s as the migrations folder', (_case, migrationsFolder) => {
    expect(refusalOf({ migrationsFolder })).toBe("The instance's migrationsFolder is invalid: it must be an absolute path.")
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
