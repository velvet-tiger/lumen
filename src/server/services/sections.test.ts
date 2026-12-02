import { describe, expect, it } from 'vitest'

import { parseInstanceSections } from '../../instance/server/sections.ts'
import { describeSections } from './sections.ts'

// A rail of its own, not the instance's, so the builder cannot pass by matching the instance's slugs.
const fixture = parseInstanceSections(
  {
    sections: [
      { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
      { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
      { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'staff',
  },
  { recordTypeNames: ['page', 'person'] },
)

describe('describeSections', () => {
  it('serves every section in rail order, with the landing section', () => {
    expect(describeSections(fixture, 'head-office')).toEqual({
      sections: [
        { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
        { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'head-office' } },
        { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
        { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
      ],
      landingSection: 'staff',
    })
  })

  it('gives the section that lists Persons the person directory as its home, and no other section a home', () => {
    const homes = describeSections(fixture, 'elsewhere').sections.flatMap((section) =>
      section.shows.kind === 'records' ? [[section.slug, section.shows.homeWorkspace]] : [],
    )

    expect(homes).toEqual([
      ['guides', null],
      ['staff', 'elsewhere'],
    ])
  })
})
