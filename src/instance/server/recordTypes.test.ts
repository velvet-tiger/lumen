import { describe, expect, it } from 'vitest'

import { RECORD_TYPES } from '../../server/records/registry.ts'

/** The instance's external references (VEL-557, ADR-0026): the real registry, not the fixture. */
describe('the instance’s external references', () => {
  const declared = (type: string) => (RECORD_TYPES.find(type)?.externalRefs ?? []).map((ref) => `${ref.provider}:${ref.objectType}`)

  it('gives Vendors Kelpie companies and Projects Kelpie deals, opportunities and partnerships', () => {
    expect(declared('vendor')).toEqual(['kelpie:company'])
    expect(declared('project')).toEqual(['kelpie:deal', 'kelpie:opportunity', 'kelpie:partnership'])
  })

  it('gives no other type a reference, and no type a Kelpie person', () => {
    for (const type of RECORD_TYPES.types.filter((candidate) => !['vendor', 'project'].includes(candidate.name))) {
      expect(declared(type.name)).toEqual([])
    }
  })
})
