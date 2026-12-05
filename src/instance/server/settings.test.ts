import { describe, expect, it } from 'vitest'

import { describeGrantRoleOutcome } from '../../server/services/workspaces.ts'
import { serverInstance as fixtureServerInstance } from '../../server/testing/fixtureInstance/settings.ts'
import { instanceSections as fixtureSections } from '../../server/testing/fixtureInstance/sections.ts'
import { serverInstanceContract } from './instance.ts'
import { instanceSections } from './sections.ts'
import { parseServerInstanceSettings, serverInstance } from './settings.ts'

// A fixture instance, not Literad's, so an adopter's own settings pass too.
const valid = {
  seedWorkspaces: [
    { slug: 'head-office', name: 'Head office' },
    { slug: 'acme', name: 'Acme' },
  ],
  personDirectorySlug: 'head-office',
  starterTags: ['Finance', 'Legal'],
  starterContractingEntities: [
    { key: 'acme_pty_ltd', name: 'Acme Pty Ltd' },
    { key: 'acme_labs', name: 'Acme Labs' },
  ],
  legacyContractingEntities: { acme: ['acme_pty_ltd'], both: ['acme_pty_ltd', 'acme_labs'] },
}

describe('parseServerInstanceSettings', () => {
  it('returns valid settings with the person directory resolved to its seeded workspace', () => {
    expect(parseServerInstanceSettings(valid)).toEqual({
      seedWorkspaces: valid.seedWorkspaces,
      personDirectory: { slug: 'head-office', name: 'Head office' },
      starterTags: ['Finance', 'Legal'],
      starterContractingEntities: valid.starterContractingEntities,
      legacyContractingEntities: valid.legacyContractingEntities,
    })
  })

  it('stores a starter tag as the tag service would, with its spaces normalised', () => {
    expect(parseServerInstanceSettings({ ...valid, starterTags: ['  Sales\u00a0and  marketing '] }).starterTags).toEqual(['Sales and marketing'])
  })

  it('accepts an instance with no starter tags', () => {
    expect(parseServerInstanceSettings({ ...valid, starterTags: [] }).starterTags).toEqual([])
  })

  it.each([
    ['no seeded workspaces', { seedWorkspaces: [] }, 'seedWorkspaces is empty'],
    ['a slug with capitals', { seedWorkspaces: [{ slug: 'Head-Office', name: 'Head office' }] }, 'seedWorkspaces.0.slug must be lower-case'],
    ['an empty workspace name', { seedWorkspaces: [{ slug: 'head-office', name: '  ' }] }, 'seedWorkspaces.0.name Enter a name'],
    ['a missing workspace name', { seedWorkspaces: [{ slug: 'head-office' }] }, 'seedWorkspaces.0.name is not set'],
    ['a starter tag that is a number', { starterTags: [7] }, 'starterTags.0 has the wrong type'],
    ['a workspace name with a zero-width space', { seedWorkspaces: [{ slug: 'head-office', name: 'Head\u200Boffice' }] }, 'seedWorkspaces.0.name Use visible characters only'],
    [
      'a slug seeded twice',
      { seedWorkspaces: [valid.seedWorkspaces[0], { slug: 'head-office', name: 'Again' }] },
      'seedWorkspaces names "head-office" twice',
    ],
    ['a person directory that is not seeded', { personDirectorySlug: 'people' }, 'personDirectorySlug must be the slug of a seeded workspace'],
    ['two tags that differ only in case', { starterTags: ['Legal', 'legal'] }, 'starterTags names "legal" twice'],
    ['an empty tag', { starterTags: [' '] }, 'starterTags.0 Enter a name'],
    ['a tag longer than a tag may be', { starterTags: ['x'.repeat(81)] }, 'starterTags.0'],
    ['a tag with a hidden character', { starterTags: ['Le\u200bgal'] }, 'starterTags.0'],
    ['two tags that differ only in spacing', { starterTags: ['Sales and marketing', 'Sales  and\u00a0marketing'] }, 'starterTags names "sales and marketing" twice'],
    ['a slug longer than a route accepts', { seedWorkspaces: [{ slug: 'a'.repeat(101), name: 'Long' }], personDirectorySlug: 'a'.repeat(101) }, 'seedWorkspaces.0.slug is longer than 100 characters'],
    ['a starter entity key with spaces', { starterContractingEntities: [{ key: 'Acme Pty', name: 'Acme' }] }, 'starterContractingEntities.0.key must be lower-case'],
    ['a starter entity with no name', { starterContractingEntities: [{ key: 'acme' }] }, 'starterContractingEntities.0.name is not set'],
    [
      'a starter entity key named twice',
      { starterContractingEntities: [{ key: 'acme', name: 'Acme' }, { key: 'acme', name: 'Acme again' }], legacyContractingEntities: {} },
      'starterContractingEntities names the key "acme" twice',
    ],
    [
      'two starter entity names that differ only in case',
      { starterContractingEntities: [{ key: 'acme', name: 'Acme' }, { key: 'acme_two', name: 'ACME' }], legacyContractingEntities: {} },
      'starterContractingEntities names "acme" twice',
    ],
    ['a legacy value that maps to no key', { legacyContractingEntities: { acme: [] } }, 'legacyContractingEntities.acme'],
    ['a legacy value that maps to a key that is not a starter', { legacyContractingEntities: { acme: ['acme_holdings'] } }, 'legacyContractingEntities.acme names "acme_holdings", which is not a starter key'],
    ['a legacy value that maps to one key twice', { legacyContractingEntities: { both: ['acme_labs', 'acme_labs'] } }, 'legacyContractingEntities.both names "acme_labs" twice'],
    ['a missing legacy map', { legacyContractingEntities: undefined }, 'legacyContractingEntities is not set'],
    ['an unknown setting', { brand: 'Acme' }, 'Unrecognized key'],
    ['an unknown key on a seeded workspace', { seedWorkspaces: [{ ...valid.seedWorkspaces[0], nmae: 'x' }] }, 'Unrecognized key'],
    ['an unknown key on a starter entity', { starterContractingEntities: [{ key: 'acme_pty_ltd', name: 'Acme', extra: 1 }], legacyContractingEntities: {} }, 'Unrecognized key'],
    ['the settings contracting entities had before ADR-0025', { contractingEntities: { values: ['acme'] } }, 'Unrecognized key'],
  ])('refuses %s, naming the file and the field', (_case, change, message) => {
    const parse = () => parseServerInstanceSettings({ ...valid, ...change })

    expect(parse).toThrow('src/instance/server/settings.ts')
    expect(parse).toThrow(message)
  })

  it('refuses settings with no starter tags field', () => {
    const { starterTags: _left, ...rest } = valid

    expect(() => parseServerInstanceSettings(rest)).toThrow('starterTags is not set')
  })
})

describe("Literad's instance", () => {
  it('keeps Company as the person directory and seeds Company, Nextrad and Literad', () => {
    expect(serverInstance.personDirectory).toEqual({ slug: 'company', name: 'Company' })
    expect(serverInstance.seedWorkspaces.map((seed) => seed.slug)).toEqual(['company', 'nextrad', 'literad'])
    expect(serverInstance.starterContractingEntities).toEqual([
      { key: 'literad', name: 'Literad' },
      { key: 'nextrad', name: 'Nextrad' },
    ])
    // `both` was one value before ADR-0025. It means each entity.
    expect(serverInstance.legacyContractingEntities).toEqual({ literad: ['literad'], nextrad: ['nextrad'], both: ['literad', 'nextrad'] })
  })

  it('keeps the message `make member` gave for an unknown workspace before the names moved to the instance', () => {
    expect(describeGrantRoleOutcome({ kind: 'no_workspace', workspace: 'no-such-workspace' })).toBe(
      'No workspace "no-such-workspace". Run `make seed` to create Company, Nextrad and Literad.',
    )
  })
})

// The `instance` test project must not get core's test fixture (VEL-588), so
// these files check this instance, not the fixture.
describe('the instance test project', () => {
  it("loads this instance's own files, not core's test fixture", () => {
    expect(serverInstance).not.toBe(fixtureServerInstance)
    expect(instanceSections).not.toBe(fixtureSections)
    expect(serverInstanceContract.settings).toBe(serverInstance)
    expect(serverInstanceContract.sections).toBe(instanceSections)
  })
})
