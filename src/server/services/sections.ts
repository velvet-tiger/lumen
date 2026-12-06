import type { InstanceSection, InstanceSections, SectionIconName } from '../../instance/server/sections.ts'
import { isInstanceGroup } from '../instance/sections.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'

/**
 * The rail as the API serves it (plan §7.1, ADR-0020). The web reads the rail
 * from here, so an instance sets its sections once, in
 * `src/instance/server/sections.ts`. Knows nothing about HTTP;
 * `routes/sections.ts` is the adapter.
 */

/** What one section shows. A records section names the workspace that holds all its records, or null when each workspace has its own. */
export type SectionShowsView =
  | { readonly kind: 'records'; readonly recordType: string; readonly homeWorkspace: string | null }
  | { readonly kind: 'search' }
  | { readonly kind: 'settings' }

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
 * Builds the served rail from an instance's rail. Every Person lives in one
 * workspace (ADR-0007), so the section that lists Persons names
 * `personDirectorySlug` as its home. Every other section has none.
 */
export function describeSections(sections: InstanceSections, personDirectorySlug: string): SectionsView {
  return {
    sections: sections.sections.map((entry): RailEntryView =>
      isInstanceGroup(entry)
        ? { slug: entry.slug, label: entry.label, sections: entry.sections.map((section) => describeSection(section, personDirectorySlug)) }
        : describeSection(entry, personDirectorySlug),
    ),
    landingSection: sections.landingSection,
  }
}

function describeSection(section: InstanceSection, personDirectorySlug: string): SectionView {
  return {
    slug: section.slug,
    label: section.label,
    icon: section.icon,
    shows:
      section.shows.kind === 'records'
        ? {
            kind: 'records',
            recordType: section.shows.recordType,
            homeWorkspace: section.shows.recordType === PERSON_RECORD_TYPE ? personDirectorySlug : null,
          }
        : section.shows,
  }
}
