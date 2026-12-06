import { describe, expect, it } from 'vitest'

import { parseInstanceSections } from '../../instance/server/sections.ts'
import { describeSections } from './sections.ts'
import type { RailEntryView, SectionView } from './sections.ts'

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

// A group between two sections, holding a Person list and a vendor list.
const grouped = parseInstanceSections(
  {
    sections: [
      { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
      {
        slug: 'directory',
        label: 'Directory',
        sections: [
          { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
          { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
        ],
      },
      { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
      { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'staff',
  },
  { recordTypeNames: ['page', 'person', 'vendor'] },
)

/** Every section of a served rail, a group's sections in its place. */
function flatSections(entries: readonly RailEntryView[]): SectionView[] {
  return entries.flatMap((entry) => ('sections' in entry ? [...entry.sections] : [entry]))
}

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
    const homes = flatSections(describeSections(fixture, 'elsewhere').sections).flatMap((section) =>
      section.shows.kind === 'records' ? [[section.slug, section.shows.homeWorkspace]] : [],
    )

    expect(homes).toEqual([
      ['guides', null],
      ['staff', 'elsewhere'],
    ])
  })

  it('serves a group in its place, with its sections in order and no icon of its own', () => {
    expect(describeSections(grouped, 'head-office')).toEqual({
      sections: [
        { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
        {
          slug: 'directory',
          label: 'Directory',
          sections: [
            { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'head-office' } },
            { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor', homeWorkspace: null } },
          ],
        },
        { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
        { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
      ],
      landingSection: 'staff',
    })
  })

  it('gives the Person home to a Person section inside a group, and no other section in a group a home', () => {
    const homes = flatSections(describeSections(grouped, 'elsewhere').sections).flatMap((section) =>
      section.shows.kind === 'records' ? [[section.slug, section.shows.homeWorkspace]] : [],
    )

    expect(homes).toEqual([
      ['guides', null],
      ['staff', 'elsewhere'],
      ['suppliers', null],
    ])
  })
})
