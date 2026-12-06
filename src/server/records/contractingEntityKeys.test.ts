import { describe, expect, it } from 'vitest'

import { addedContractingEntityKeys } from './contractingEntityKeys.ts'

const list = { key: 'parties', list: true } as const
const single = { key: 'holder', list: false } as const

describe('the contracting entity keys a write adds (ADR-0025, VEL-608)', () => {
  it('names each key a list or single field gains, with its path, and leaves out keys it already held', () => {
    expect(addedContractingEntityKeys([list, single], { parties: ['north', 'south'], holder: 'east' }, null)).toEqual([
      { path: 'fields.parties.0', value: 'north' },
      { path: 'fields.parties.1', value: 'south' },
      { path: 'fields.holder', value: 'east' },
    ])

    expect(addedContractingEntityKeys([list, single], { parties: ['north', 'west'], holder: 'east' }, { parties: ['north'], holder: 'east' })).toEqual([
      { path: 'fields.parties.1', value: 'west' },
    ])
  })

  it('treats a key carried over from a value of the other shape as new, so it is checked', () => {
    // A list field that held one text value before ADR-0025, and a single field holding a list.
    expect(addedContractingEntityKeys([list], { parties: ['old'] }, { parties: 'old' })).toEqual([{ path: 'fields.parties.0', value: 'old' }])
    expect(addedContractingEntityKeys([single], { holder: 'old' }, { holder: ['old'] })).toEqual([{ path: 'fields.holder', value: 'old' }])
  })

  it('reads only text, and nothing from a field of the wrong shape', () => {
    expect(addedContractingEntityKeys([list, single], { parties: ['north', 7], holder: ['east'] }, null)).toEqual([{ path: 'fields.parties.0', value: 'north' }])
  })
})
