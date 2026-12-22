import { describe, expect, it } from 'vitest'

import { serverInstanceContract } from './instance.ts'
import { serverInstance } from './settings.ts'
import { instanceSections, parseInstanceSections } from './sections.ts'

// A fixture rail, not Literad's, so an adopter's own sections pass too.
const recordTypeNames = ['page', 'vendor']

const guides = { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } }
const suppliers = { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } }
const find = { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } }
const settings = { slug: 'settings', label: 'Settings', icon: 'settings', shows: { kind: 'settings' } }

const valid = {
  sections: [guides, suppliers, find, settings],
  landingSection: 'guides',
}

const sectionsWith = (...sections: unknown[]) => ({ ...valid, sections })

const parse = (input: unknown) => parseInstanceSections(input, { recordTypeNames })

describe('parseInstanceSections', () => {
  it('returns the sections in the order given, with the landing section', () => {
    expect(parse(valid)).toEqual(valid)
  })

  it('trims a label before it is stored', () => {
    expect(parse(sectionsWith({ ...guides, label: '  Guides ' }, suppliers, find, settings)).sections[0]?.label).toBe('Guides')
  })

  // The length limit applies to the trimmed name, so spaces around it do not count.
  it('measures a label after trimming it', () => {
    const label = `${'x'.repeat(40)}   `

    expect(parse(sectionsWith({ ...guides, label }, suppliers, find, settings)).sections[0]?.label).toBe('x'.repeat(40))
  })

  it('accepts a rail with no search section', () => {
    expect(parse(sectionsWith(guides, suppliers, settings)).sections.map((section) => section.slug)).toEqual(['guides', 'suppliers', 'settings'])
  })

  it('accepts a group of records sections in place of sections, and keeps its sections in order', () => {
    const rail = { sections: [{ slug: 'library', label: 'Library', sections: [guides, suppliers] }, find, settings], landingSection: 'guides' }

    expect(parse(rail)).toEqual(rail)
  })

  it.each([
    ['no sections', { ...valid, sections: [] }, 'sections is empty'],
    ['no sections field', { landingSection: 'guides' }, 'sections is not set'],
    ['a slug with capitals', sectionsWith({ ...guides, slug: 'Guides' }, suppliers, find, settings), 'sections.0.slug must be lower-case'],
    ['a slug of new', sectionsWith({ ...guides, slug: 'new' }, suppliers, find, settings), 'sections.0.slug must not be "new"'],
    ['a slug longer than 100 characters', sectionsWith({ ...guides, slug: 'a'.repeat(101) }, suppliers, find, settings), 'sections.0.slug is longer than 100 characters'],
    ['a slug named twice', sectionsWith(guides, { ...suppliers, slug: 'guides' }, find, settings), 'sections names "guides" twice'],
    ['an empty label', sectionsWith({ ...guides, label: '  ' }, suppliers, find, settings), 'sections.0.label Enter a name'],
    ['a label longer than 40 characters', sectionsWith({ ...guides, label: 'x'.repeat(41) }, suppliers, find, settings), 'sections.0.label is longer than 40 characters'],
    ['a label with a text-direction override', sectionsWith({ ...guides, label: 'Gui‮de' }, suppliers, find, settings), 'sections.0.label Use visible characters only'],
    ['a label that is not set', sectionsWith({ slug: 'guides', icon: 'book-open', shows: guides.shows }, suppliers, find, settings), 'sections.0.label is not set'],
    ['a label that is a number', sectionsWith({ ...guides, label: 40 }, suppliers, find, settings), 'sections.0.label has the wrong type'],
    ['an icon the web does not map', sectionsWith({ ...guides, icon: 'home' }, suppliers, find, settings), 'sections.0.icon must be one of book-open, boxes'],
    ['no icon', sectionsWith({ slug: 'guides', label: 'Guides', shows: guides.shows }, suppliers, find, settings), 'sections.0.icon is not set'],
    ['no shows', sectionsWith({ slug: 'guides', label: 'Guides', icon: 'book-open' }, suppliers, find, settings), 'sections.0.shows is not set'],
    ['a kind of section the web does not know', sectionsWith({ ...guides, shows: { kind: 'map' } }, suppliers, find, settings), 'sections.0.shows.kind must be one of the kinds records, search, settings or activity'],
    ['a records section with no record type', sectionsWith({ ...guides, shows: { kind: 'records' } }, suppliers, find, settings), 'sections.0.shows.recordType is not set'],
    [
      'a record type the instance does not register',
      sectionsWith({ ...guides, shows: { kind: 'records', recordType: 'contract' } }, suppliers, find, settings),
      'sections.0.shows.recordType names a record type the instance does not register: "contract"',
    ],
    [
      'a record type listed by two sections',
      sectionsWith(guides, { ...suppliers, shows: { kind: 'records', recordType: 'page' } }, find, settings),
      'sections lists the record type "page" in two sections',
    ],
    [
      'no settings section',
      sectionsWith(guides, suppliers, find),
      'sections must have exactly one section whose shows.kind is "settings"',
    ],
    [
      'two settings sections',
      sectionsWith(guides, suppliers, find, settings, { ...settings, slug: 'account' }),
      'sections must have exactly one section whose shows.kind is "settings"',
    ],
    ['two search sections', sectionsWith(guides, suppliers, find, { ...find, slug: 'lookup' }, settings), 'sections must have at most one section whose shows.kind is "search"'],
    ['a landing section that is not a section', { ...valid, landingSection: 'nowhere' }, 'landingSection must be the slug of one of the sections'],
    ['no landing section', { sections: valid.sections }, 'landingSection is not set'],
    ['an unknown key on a section', sectionsWith({ ...guides, colour: 'teal' }, suppliers, find, settings), 'sections.0 Unrecognized key: "colour"'],
    [
      'an unknown key on the shows of a search section',
      sectionsWith(guides, suppliers, { ...find, shows: { kind: 'search', recordType: 'page' } }, settings),
      'sections.2.shows Unrecognized key: "recordType"',
    ],
    // A top-level issue has no path, so the message has an empty path before its space.
    ['an unknown top-level key', { ...valid, brand: 'Acme' }, 'invalid:  Unrecognized key: "brand"'],
    ['an empty group', sectionsWith({ slug: 'library', label: 'Library', sections: [] }, find, settings), 'sections.0.sections is empty'],
    ['a group with no label', sectionsWith({ slug: 'library', sections: [guides] }, find, settings), 'sections.0.label is not set'],
    [
      'a group inside a group',
      sectionsWith({ slug: 'library', label: 'Library', sections: [{ slug: 'inner', label: 'Inner', sections: [guides] }] }, find, settings),
      'sections.0.sections.0 Unrecognized key: "sections"',
    ],
    [
      'a search section inside a group',
      sectionsWith({ slug: 'library', label: 'Library', sections: [guides, find] }, settings),
      'sections.0.sections.1.shows.kind must be records, because a group holds records sections only',
    ],
    [
      'a settings section inside a group',
      sectionsWith({ slug: 'library', label: 'Library', sections: [guides, { ...settings, slug: 'account' }] }, find),
      'sections.0.sections.1.shows.kind must be records, because a group holds records sections only',
    ],
    [
      'an activity section inside a group',
      sectionsWith({ slug: 'library', label: 'Library', sections: [guides, { slug: 'activity', label: 'Activity', icon: 'activity', shows: { kind: 'activity' } }] }, find, settings),
      'sections.0.sections.1.shows.kind must be records, because a group holds records sections only',
    ],
    [
      'a record type inside a group that the instance does not register',
      sectionsWith({ slug: 'library', label: 'Library', sections: [{ ...guides, shows: { kind: 'records', recordType: 'contract' } }] }, find, settings),
      'sections.0.sections.0.shows.recordType names a record type the instance does not register: "contract"',
    ],
    [
      'a record type inside a group and again at the top',
      sectionsWith({ slug: 'library', label: 'Library', sections: [guides] }, { ...suppliers, shows: { kind: 'records', recordType: 'page' } }, find, settings),
      'sections lists the record type "page" in two sections',
    ],
    [
      'a group slug that a section also uses',
      sectionsWith({ slug: 'find', label: 'Library', sections: [guides] }, find, settings),
      'sections names "find" twice',
    ],
    [
      'a group slug as the landing section',
      { sections: [{ slug: 'library', label: 'Library', sections: [guides] }, find, settings], landingSection: 'library' },
      'landingSection must be the slug of one of the sections',
    ],
  ])('refuses %s, naming the file and the field', (_case, input, message) => {
    expect(() => parse(input)).toThrow('src/instance/server/sections.ts')
    expect(() => parse(input)).toThrow(message)
  })
})

describe("Literad's rail", () => {
  it('lists the entries in rail order, with the data and compliance sections in groups, and lands on the handbook', () => {
    expect(instanceSections.sections.map((entry) => entry.slug)).toEqual(['handbook', 'data', 'compliance', 'activity', 'search', 'settings'])
    expect(instanceSections.landingSection).toBe('handbook')
  })

  it('holds Projects, Systems, People, Vendors and Contracts in the data group, in that order', () => {
    const group = instanceSections.sections.find((entry) => entry.slug === 'data')

    expect(group).toMatchObject({ slug: 'data', label: 'Data' })
    expect(group && 'sections' in group ? group.sections.map((section) => section.slug) : []).toEqual(['projects', 'systems', 'people', 'vendors', 'contracts'])
  })

  it('holds Frameworks, Obligations, Controls and Evidence in the compliance group, in that order', () => {
    const group = instanceSections.sections.find((entry) => entry.slug === 'compliance')

    expect(group).toMatchObject({ slug: 'compliance', label: 'Compliance' })
    expect(group && 'sections' in group ? group.sections.map((section) => section.slug) : []).toEqual(['frameworks', 'obligations', 'controls', 'evidence'])
  })
})

describe('the server instance contract', () => {
  it('holds the settings, the record types and the sections, each as its module loads them', () => {
    expect(serverInstanceContract.settings).toBe(serverInstance)
    expect(serverInstanceContract.recordTypes.map((type) => type.name)).toEqual(['project', 'person', 'vendor', 'contract', 'system', 'page', 'framework', 'obligation', 'control', 'evidence'])
    expect(serverInstanceContract.sections).toBe(instanceSections)
  })
})
