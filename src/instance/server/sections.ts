import { parseInstanceSections } from '../../server/instance/sections.ts'
import type { InstanceSections } from '../../server/instance/sections.ts'
import { instanceRecordTypes } from './recordTypes.ts'

export { SECTION_ICON_NAMES, parseInstanceSections } from '../../server/instance/sections.ts'
export type {
  InstanceGroup,
  InstanceRailEntry,
  InstanceRecordsSection,
  InstanceSection,
  InstanceSections,
  SectionIconName,
} from '../../server/instance/sections.ts'

/**
 * The rail of this instance, in rail order (plan §7.1, ADR-0020). A section's
 * slug is the URL segment after the workspace.
 *
 * A section that lists a record type names it in `shows`. `instanceRecordTypes`
 * in `recordTypes.ts` must list that type, and only one section may list it.
 *
 * A group holds records sections and shows as one item in the top menu, with
 * its sections in the sidebar. Its sections keep their own slugs and URLs.
 * Search and settings stay at the top level of the rail.
 *
 * No section names a home workspace. Every records section, People included,
 * lists the records of the workspace being viewed (ADR-0031).
 *
 * The order of `sections` is the rail order: the first entry is at the top.
 */

/**
 * Literad's rail. `GET /v1/sections` serves it to the web (VEL-586), which
 * keeps no copy of its own.
 */
export const instanceSections: InstanceSections = parseInstanceSections(
  {
    sections: [
      { slug: 'handbook', label: 'Handbook', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
      {
        slug: 'data',
        label: 'Data',
        sections: [
          { slug: 'projects', label: 'Projects', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'project' } },
          { slug: 'systems', label: 'Systems', icon: 'server', shows: { kind: 'records', recordType: 'system' } },
          { slug: 'people', label: 'People', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
          { slug: 'vendors', label: 'Vendors', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
          { slug: 'contracts', label: 'Contracts', icon: 'file-text', shows: { kind: 'records', recordType: 'contract' } },
        ],
      },
      {
        slug: 'compliance',
        label: 'Compliance',
        sections: [
          { slug: 'frameworks', label: 'Frameworks', icon: 'scale', shows: { kind: 'records', recordType: 'framework' } },
          { slug: 'obligations', label: 'Obligations', icon: 'list-checks', shows: { kind: 'records', recordType: 'obligation' } },
          { slug: 'controls', label: 'Controls', icon: 'shield-check', shows: { kind: 'records', recordType: 'control' } },
          { slug: 'evidence', label: 'Evidence', icon: 'file-check', shows: { kind: 'records', recordType: 'evidence' } },
        ],
      },
      { slug: 'activity', label: 'Activity', icon: 'activity', shows: { kind: 'activity' } },
      { slug: 'search', label: 'Search', icon: 'search', shows: { kind: 'search' } },
      { slug: 'settings', label: 'Settings', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'handbook',
  },
  { recordTypeNames: instanceRecordTypes.map((type) => type.name) },
)
