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
    expect(describeSections(fixture)).toEqual({
      sections: [
        { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
        { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
        { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
        { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
      ],
      landingSection: 'staff',
    })
  })

  it('names no home workspace for any records section, People included (ADR-0031)', () => {
    const shows = flatSections(describeSections(fixture).sections).flatMap((section) => (section.shows.kind === 'records' ? [Object.keys(section.shows).sort()] : []))

    expect(shows).toEqual([
      ['kind', 'recordType'],
      ['kind', 'recordType'],
    ])
  })

  it('serves a group in its place, with its sections in order and no icon of its own', () => {
    expect(describeSections(grouped)).toEqual({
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
    })
  })

  it('names no home workspace for a Person section inside a group', () => {
    const staff = flatSections(describeSections(grouped).sections).find((section) => section.slug === 'staff')

    expect(staff?.shows).toEqual({ kind: 'records', recordType: 'person' })
  })
})
