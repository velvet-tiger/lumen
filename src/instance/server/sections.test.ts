import { describe, expect, it } from 'vitest'
import type { LucideIcon } from 'lucide-react'
import { BookOpenIcon, BoxesIcon, FolderKanbanIcon, SearchIcon, ServerIcon, SettingsIcon, UsersIcon } from 'lucide-react'

import { PERSON_RECORD_TYPE } from '../../server/records/recordTypes.ts'
import { NEW_RECORD_SEGMENT, homeWorkspaceForSection, recordTypeForSection } from '../../web/records/recordSections.ts'
import { defaultSectionSlug, sections as webSections, settingsSectionSlug } from '../../web/shell/sections.ts'
import { serverInstanceContract } from './instance.ts'
import { serverInstance } from './settings.ts'
import type { SectionIconName } from './sections.ts'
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

  it.each([
    ['no sections', { ...valid, sections: [] }, 'sections is empty'],
    ['no sections field', { landingSection: 'guides' }, 'sections is not set'],
    ['a slug with capitals', sectionsWith({ ...guides, slug: 'Guides' }, suppliers, find, settings), 'sections.0.slug must be lower-case'],
    ['a slug of new', sectionsWith({ ...guides, slug: 'new' }, suppliers, find, settings), 'sections.0.slug must not be "new"'],
    ['a slug longer than 100 characters', sectionsWith({ ...guides, slug: 'a'.repeat(101) }, suppliers, find, settings), 'sections.0.slug is longer than 100 characters'],
    ['a slug named twice', sectionsWith(guides, { ...suppliers, slug: 'guides' }, find, settings), 'sections names "guides" twice'],
    ['an empty label', sectionsWith({ ...guides, label: '  ' }, suppliers, find, settings), 'sections.0.label Enter a name'],
    ['a label longer than 40 characters', sectionsWith({ ...guides, label: 'x'.repeat(41) }, suppliers, find, settings), 'sections.0.label is longer than 40 characters'],
    ['a label with a text-direction override', sectionsWith({ ...guides, label: 'Gui\u202Ede' }, suppliers, find, settings), 'sections.0.label Use visible characters only'],
    ['a label that is not set', sectionsWith({ slug: 'guides', icon: 'book-open', shows: guides.shows }, suppliers, find, settings), 'sections.0.label is not set'],
    ['a label that is a number', sectionsWith({ ...guides, label: 40 }, suppliers, find, settings), 'sections.0.label has the wrong type'],
    ['an icon the web does not map', sectionsWith({ ...guides, icon: 'home' }, suppliers, find, settings), 'sections.0.icon must be one of book-open, boxes'],
    ['no icon', sectionsWith({ slug: 'guides', label: 'Guides', shows: guides.shows }, suppliers, find, settings), 'sections.0.icon is not set'],
    ['no shows', sectionsWith({ slug: 'guides', label: 'Guides', icon: 'book-open' }, suppliers, find, settings), 'sections.0.shows is not set'],
    ['a kind of section the web does not know', sectionsWith({ ...guides, shows: { kind: 'map' } }, suppliers, find, settings), 'sections.0.shows.kind must be one of the kinds records, search or settings'],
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
  ])('refuses %s, naming the file and the field', (_case, input, message) => {
    expect(() => parse(input)).toThrow('src/instance/server/sections.ts')
    expect(() => parse(input)).toThrow(message)
  })
})

describe("Literad's rail", () => {
  it('lists the sections in rail order and lands on the handbook', () => {
    expect(instanceSections.sections.map((section) => section.slug)).toEqual(['handbook', 'vendors', 'projects', 'systems', 'people', 'search', 'settings'])
    expect(instanceSections.landingSection).toBe('handbook')
  })
})

// Guards the web's copy of the rail until VEL-586 removes it. Until then a change
// to the rail must be made on both sides, or this suite fails.
describe('the web copy of the rail', () => {
  it('lists the same sections, in the same order, with the same labels', () => {
    expect(instanceSections.sections.map((section) => [section.slug, section.label])).toEqual(webSections.map((section) => [section.slug, section.label]))
  })

  it('lands on the same section as the web default', () => {
    expect(instanceSections.landingSection).toBe(defaultSectionSlug)
  })

  it('names the same settings section as the web', () => {
    expect(instanceSections.sections.find((section) => section.shows.kind === 'settings')?.slug).toBe(settingsSectionSlug)
  })

  it.each(
    instanceSections.sections.map((section): [string, string | null] => [
      section.slug,
      section.shows.kind === 'records' && section.shows.recordType === PERSON_RECORD_TYPE ? serverInstance.personDirectory.slug : null,
    ]),
  )('resolves the home workspace of %s as the person directory does', (slug, home) => {
    expect(homeWorkspaceForSection(slug)).toBe(home)
  })

  // The type forces every icon name to have a Lucide icon, so a new name fails here until the web maps it.
  const lucideByIconName: Record<SectionIconName, LucideIcon> = {
    'book-open': BookOpenIcon,
    boxes: BoxesIcon,
    'folder-kanban': FolderKanbanIcon,
    server: ServerIcon,
    users: UsersIcon,
    search: SearchIcon,
    settings: SettingsIcon,
  }

  it.each(instanceSections.sections.map((section): [string, SectionIconName] => [section.slug, section.icon]))(
    'draws %s with the icon its instance section names',
    (slug, icon) => {
      expect(webSections.find((section) => section.slug === slug)?.icon).toBe(lucideByIconName[icon])
    },
  )

  it.each(
    instanceSections.sections.map((section): [string, string | null] => [section.slug, section.shows.kind === 'records' ? section.shows.recordType : null]),
  )('lists the same record type as the web for %s', (slug, recordType) => {
    expect(recordTypeForSection(slug)).toBe(recordType)
  })

  it('refuses the slug that the web reserves for the create screen', () => {
    expect(NEW_RECORD_SEGMENT).toBe('new')
    expect(() => parse(sectionsWith({ ...guides, slug: NEW_RECORD_SEGMENT }, suppliers, find, settings))).toThrow('sections.0.slug must not be "new"')
  })
})

describe('the server instance contract', () => {
  it('holds the settings, the record types and the sections, each as its module loads them', () => {
    expect(serverInstanceContract.settings).toBe(serverInstance)
    expect(serverInstanceContract.recordTypes.map((type) => type.name)).toEqual(['project', 'person', 'vendor', 'system', 'page'])
    expect(serverInstanceContract.sections).toBe(instanceSections)
  })
})
