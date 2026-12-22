import { describe, expect, it } from 'vitest'

import type { ServedSections } from '../api/sectionsApi.ts'
import { RailError, mainMenuItems, railFrom, railItemPath, topLevelItemFor } from './sections.ts'
import type { RailGroup } from './sections.ts'

// Neutral slugs, so the helpers cannot pass by matching an adopter's rail.
const served: ServedSections = {
  sections: [
    { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
    {
      slug: 'library',
      label: 'Library',
      sections: [
        { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
        { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      ],
    },
    { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
    { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'guides',
}

const rail = railFrom(served)

describe('mainMenuItems', () => {
  it('lists the top-level items in rail order, leaving out search and settings', () => {
    expect(mainMenuItems(rail).map((item) => item.slug)).toEqual(['guides', 'library'])
  })
})

describe('topLevelItemFor', () => {
  it('finds a top-level section itself', () => {
    expect(topLevelItemFor(rail, 'guides')?.slug).toBe('guides')
  })

  it('finds the group that holds a section', () => {
    expect(topLevelItemFor(rail, 'staff')?.slug).toBe('library')
  })

  it('finds the search and settings sections, which the top menu does not show', () => {
    expect(topLevelItemFor(rail, 'admin')?.slug).toBe('admin')
    expect(topLevelItemFor(rail, 'find')?.slug).toBe('find')
  })

  it('finds nothing for no section or a slug the rail does not hold', () => {
    expect(topLevelItemFor(rail, undefined)).toBeUndefined()
    expect(topLevelItemFor(rail, 'nowhere')).toBeUndefined()
    // A group is not a section, so its own slug names no section.
    expect(topLevelItemFor(rail, 'library')).toBeUndefined()
  })
})

describe('railItemPath', () => {
  it('opens a section at its own path', () => {
    const [guides] = rail.items

    if (guides === undefined) {
      throw new Error('The rail has no items.')
    }

    expect(railItemPath('alpha team', guides)).toBe('/w/alpha%20team/guides')
  })

  it('opens a group at its first section', () => {
    const library = topLevelItemFor(rail, 'suppliers')

    if (library === undefined) {
      throw new Error('The rail has no library group.')
    }

    expect(railItemPath('alpha', library)).toBe('/w/alpha/suppliers')
  })

  it('refuses a group with no sections', () => {
    const empty: RailGroup = { slug: 'empty', label: 'Empty', sections: [] }

    expect(() => railItemPath('alpha', empty)).toThrow(RailError)
  })
})

describe('the outside systems a rail names (VEL-763)', () => {
  it('are those the server gives, and none when it gives none', () => {
    expect(railFrom({ ...served, externalRefProviders: ['kelpie', 'example_desk'] }).externalRefProviders).toEqual(['kelpie', 'example_desk'])
    expect(rail.externalRefProviders).toEqual([])
  })
})
