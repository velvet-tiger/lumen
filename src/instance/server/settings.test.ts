import { describe, expect, it } from 'vitest'

import { checkServerInstance } from '../../server/index.ts'
import { describeGrantRoleOutcome } from '../../server/services/workspaces.ts'
import { fixtureInstance } from '../../server/testing/fixtureInstance/instance.ts'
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

  it('keeps the message `make member` gave for an unknown workspace before the names moved to the instance', () => {
    expect(describeGrantRoleOutcome({ kind: 'no_workspace', workspace: 'no-such-workspace' }, instanceSettings.seedWorkspaces)).toBe(
      'No workspace "no-such-workspace". Run `make seed` to create Company, Nextrad and Literad.',
    )
  })
})

describe('the instance passed to core', () => {
  it("holds this instance's own values, not core's test fixture", () => {
    expect(instance.settings).toBe(instanceSettings)
    expect(instance.sections).toBe(instanceSections)
    expect(instance.settings).not.toBe(fixtureInstance.settings)
    expect(instance.sections).not.toBe(fixtureInstance.sections)
  })

  it('passes the check core runs at start-up', () => {
    expect(() => checkServerInstance(instance)).not.toThrow()
  })
})
