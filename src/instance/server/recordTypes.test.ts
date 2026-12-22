import { describe, expect, it } from 'vitest'

import { checkServerInstance, describeRecordType, listRecordTypes } from '../../server/index.ts'
import { instance } from './instance.ts'
import {
  CONTRACT_LAYOUT,
  CONTROL_LAYOUT,
  EVIDENCE_LAYOUT,
  FRAMEWORK_LAYOUT,
  OBLIGATION_LAYOUT,
  PAGE_LAYOUT,
  PERSON_LAYOUT,
  PROJECT_LAYOUT,
  SYSTEM_LAYOUT,
  VENDOR_LAYOUT,
} from './layouts.ts'

const { recordTypes } = checkServerInstance(instance)

/** The instance's external references (VEL-557, ADR-0026): the real registry, not the fixture. */
describe('the instance’s external references', () => {
  const declared = (type: string) => (recordTypes.find(type)?.externalRefs ?? []).map((ref) => `${ref.provider}:${ref.objectType}`)

  it('gives Vendors Kelpie companies and Projects Kelpie deals, opportunities and partnerships', () => {
    expect(declared('vendor')).toEqual(['kelpie:company'])
    expect(declared('project')).toEqual(['kelpie:deal', 'kelpie:opportunity', 'kelpie:partnership'])
  })

  it('gives no other type a reference, and no type a Kelpie person', () => {
    for (const type of recordTypes.types.filter((candidate) => !['vendor', 'project'].includes(candidate.name))) {
      expect(declared(type.name)).toEqual([])
    }
  })
})

/** The instance's layouts (VEL-649, ADR-0029): the real registry serves each type the layout declared for it, not the default. */
describe('the instance’s record layouts', () => {
  const declared = {
    project: PROJECT_LAYOUT,
    person: PERSON_LAYOUT,
    vendor: VENDOR_LAYOUT,
    contract: CONTRACT_LAYOUT,
    system: SYSTEM_LAYOUT,
    page: PAGE_LAYOUT,
    framework: FRAMEWORK_LAYOUT,
    obligation: OBLIGATION_LAYOUT,
    control: CONTROL_LAYOUT,
    evidence: EVIDENCE_LAYOUT,
  }

  it('covers every type the instance registers', () => {
    expect(listRecordTypes(recordTypes).map((type) => type.name).toSorted()).toEqual(Object.keys(declared).toSorted())
  })

  it.each(Object.entries(declared))('serves the %s type its declared layout', (name, layout) => {
    expect(listRecordTypes(recordTypes).find((type) => type.name === name)?.layout).toBe(layout)
    expect(describeRecordType(recordTypes, name)?.layout).toBe(layout)
  })
})
