import { describe, expect, it } from 'vitest'

import { checkServerInstance } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'
import { instanceSections } from './sections.ts'
import { instanceSettings } from './settings.ts'

describe("Literad's instance", () => {
  it('seeds Company, Nextrad and Literad', () => {
    expect(instanceSettings.seedWorkspaces.map((seed) => seed.slug)).toEqual(['company', 'nextrad', 'literad'])
    expect(instanceSettings.starterContractingEntities).toEqual([
      { key: 'literad', name: 'Literad' },
      { key: 'nextrad', name: 'Nextrad' },
    ])
    // `both` was one value before ADR-0025. It means each entity.
    expect(instanceSettings.legacyContractingEntities).toEqual({ literad: ['literad'], nextrad: ['nextrad'], both: ['literad', 'nextrad'] })
  })
})

describe('the instance passed to core', () => {
  it("holds this instance's own values", () => {
    expect(instance.settings).toBe(instanceSettings)
    expect(instance.sections).toBe(instanceSections)
  })

  it('passes the check core runs at start-up', () => {
    expect(() => checkServerInstance(instance)).not.toThrow()
  })
})
