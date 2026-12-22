import { isInstanceGroup } from '../instance/sections.ts'
import type { InstanceSection, InstanceSections, SectionIconName } from '../instance/sections.ts'

/**
 * The rail as the API serves it (plan §7.1, ADR-0020). The web reads the rail
 * from here, so an instance sets its sections once. Knows nothing about HTTP;
 * `routes/sections.ts` is the adapter.
 */

/** What one section shows. A records section lists one type's records in the current workspace. */
export type SectionShowsView =
  | { readonly kind: 'records'; readonly recordType: string }
  | { readonly kind: 'search' }
  | { readonly kind: 'settings' }
  /** The workspace's activity feed (VEL-551). */
  | { readonly kind: 'activity' }
  /** A screen of the instance's own, whose component the web holds under this key (ADR-0034). */
  | { readonly kind: 'screen'; readonly screen: string }

export type SectionView = {
  readonly slug: string
  readonly label: string
  readonly icon: SectionIconName
  readonly shows: SectionShowsView
}

/** A group of records sections, served as one rail entry that opens to show them. It has no icon. */
export type GroupView = {
  readonly slug: string
  readonly label: string
  readonly sections: readonly SectionView[]
}

export type RailEntryView = SectionView | GroupView

export type SectionsView = {
  /** The entries in rail order: the first is at the top. */
  readonly sections: readonly RailEntryView[]
  /** The slug of the section a person lands on when they open a workspace. */
  readonly landingSection: string
}

/**
 * Builds the served rail from an instance's rail. Every records section,
 * People included, lists the records of the workspace being viewed
 * (ADR-0031).
 */
export function describeSections(sections: InstanceSections): SectionsView {
  return {
    sections: sections.sections.map((entry): RailEntryView =>
      isInstanceGroup(entry) ? { slug: entry.slug, label: entry.label, sections: entry.sections.map(describeSection) } : describeSection(entry),
    ),
    landingSection: sections.landingSection,
  }
}

function describeSection(section: InstanceSection): SectionView {
  return {
    slug: section.slug,
    label: section.label,
    icon: section.icon,
    shows: section.shows.kind === 'records' ? { kind: 'records', recordType: section.shows.recordType } : section.shows,
  }
}
