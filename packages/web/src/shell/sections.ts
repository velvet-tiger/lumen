import type { LucideIcon } from 'lucide-react'
import { createContext, useContext } from 'react'

import type { SectionShows, ServedSection, ServedSections } from '../api/sectionsApi.ts'
import { SECTION_ICONS } from './sectionIcons.ts'

/**
 * The areas of a workspace, in rail order (plan §7.1). The server serves them
 * from the instance's rail (VEL-586); the web keeps no list of its own. A
 * section's slug is the URL segment after the workspace:
 * `/w/:workspaceSlug/:section`.
 */
export type Section = {
  readonly slug: string
  readonly label: string
  readonly icon: LucideIcon
  /** What the section shows: a record type, search, settings, the activity feed, or a screen of the instance's own. */
  readonly shows: SectionShows
}

/**
 * A group of records sections. It has no page of its own. On wide screens it is
 * one top menu link to its first section, with its sections in the sidebar. In
 * the drawer it is one item that opens to show its sections.
 */
export type RailGroup = {
  readonly slug: string
  readonly label: string
  readonly sections: readonly Section[]
}

/** One item of the rail as drawn, in rail order: a section or a group. */
export type RailItem = Section | RailGroup

/** The loaded rail, with the sections the screens look up by role. */
export type Rail = {
  /** Every section in rail order, a group's sections in the group's place. The lookups use this list. */
  readonly sections: readonly Section[]
  /** The rail as drawn: sections and groups, in rail order. */
  readonly items: readonly RailItem[]
  /** The section a person lands on when they open a workspace. */
  readonly landing: Section
  /** Members and invitations. Every member sees it; only owners change anything. */
  readonly settings: Section
  /** Null when the instance has no search section. */
  readonly search: Section | null
  /** The names of the outside systems the instance can point at now (VEL-763). A stored reference may name one it no longer has. */
  readonly externalRefProviders: readonly string[]
  /** The keys of the instance's own panels that some type's layout places (ADR-0034). */
  readonly panels: readonly string[]
}

/** Thrown when a rail lacks a section the screens need. The API answer's checks make this a bug. */
export class RailError extends Error {
  override readonly name = 'RailError'
}

/** True for a group. Only a group has a `sections` list. */
export function isRailGroup(item: RailItem): item is RailGroup {
  return 'sections' in item
}

function sectionFrom(section: ServedSection): Section {
  return { slug: section.slug, label: section.label, icon: SECTION_ICONS[section.icon], shows: section.shows }
}

/** Builds the rail from the served sections, giving each its icon. */
export function railFrom(served: ServedSections): Rail {
  const items: RailItem[] = served.sections.map((entry) =>
    'sections' in entry ? { slug: entry.slug, label: entry.label, sections: entry.sections.map(sectionFrom) } : sectionFrom(entry),
  )
  const sections = items.flatMap((item) => (isRailGroup(item) ? item.sections : [item]))
  const landing = sections.find((section) => section.slug === served.landingSection)
  const settings = sections.find((section) => section.shows.kind === 'settings')

  if (landing === undefined) {
    throw new RailError(`The landing section "${served.landingSection}" is not one of the sections.`)
  }

  if (settings === undefined) {
    throw new RailError('The rail has no settings section.')
  }

  return {
    sections,
    items,
    landing,
    settings,
    search: sections.find((section) => section.shows.kind === 'search') ?? null,
    externalRefProviders: served.externalRefProviders ?? [],
    panels: served.panels ?? [],
  }
}

/** The loaded rail. Set by `SectionsRoot` for every signed-in screen that needs it. */
export const RailContext = createContext<Rail | null>(null)

/** The loaded rail. Throws outside `SectionsRoot`, which is a bug. */
export function useRail(): Rail {
  const rail = useContext(RailContext)

  if (rail === null) {
    throw new Error('useRail called outside a loaded rail. Render the screen under SectionsRoot.')
  }

  return rail
}

/** The section with this slug, or undefined for an unknown one. */
export function findSection(rail: Rail, slug: string | undefined): Section | undefined {
  return rail.sections.find((section) => section.slug === slug)
}

/** The section that lists a record type, or undefined for a type no section lists. */
export function sectionForRecordType(rail: Rail, typeName: string): Section | undefined {
  return rail.sections.find((section) => section.shows.kind === 'records' && section.shows.recordType === typeName)
}

/** The URL of one section in one workspace. */
export function sectionPath(workspaceSlug: string, sectionSlug: string): string {
  return `/w/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(sectionSlug)}`
}

/** True for a section the top menu leaves out: search has the search box, and settings sits at the foot of the sidebar. */
function isUtilitySection(item: RailItem): boolean {
  return !isRailGroup(item) && (item.shows.kind === 'search' || item.shows.kind === 'settings')
}

/** The top-level rail items the top menu shows, in rail order: every item except the search and settings sections. */
export function mainMenuItems(rail: Rail): readonly RailItem[] {
  return rail.items.filter((item) => !isUtilitySection(item))
}

/**
 * The top-level rail item that holds a section: the section itself, or the
 * group it sits in. Undefined when no section is given, as on an account page,
 * or when the rail does not hold it.
 */
export function topLevelItemFor(rail: Rail, sectionSlug: string | undefined): RailItem | undefined {
  if (sectionSlug === undefined) {
    return undefined
  }

  return rail.items.find((item) => (isRailGroup(item) ? item.sections.some((section) => section.slug === sectionSlug) : item.slug === sectionSlug))
}

/** The URL a top-level item opens in one workspace. A group has no page of its own, so it opens its first section. */
export function railItemPath(workspaceSlug: string, item: RailItem): string {
  if (!isRailGroup(item)) {
    return sectionPath(workspaceSlug, item.slug)
  }

  const [first] = item.sections

  // The served rail's parser refuses an empty group, so this is a bug.
  if (first === undefined) {
    throw new RailError(`The group "${item.slug}" has no sections.`)
  }

  return sectionPath(workspaceSlug, first.slug)
}
