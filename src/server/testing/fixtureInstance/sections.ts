import { parseInstanceSections } from '../../../instance/server/sections.ts'
import type { InstanceSections } from '../../../instance/server/sections.ts'
import { instanceRecordTypes } from './recordTypes.ts'

export { SECTION_ICON_NAMES, parseInstanceSections } from '../../../instance/server/sections.ts'
export type { InstanceSection, InstanceSections, SectionIconName } from '../../../instance/server/sections.ts'

/**
 * The fixture instance's rail, which core tests read in place of
 * `src/instance/server/sections.ts`. Its slugs and labels differ from any
 * adopter's, so a test cannot pass by matching one.
 */
export const instanceSections: InstanceSections = parseInstanceSections(
  {
    sections: [
      { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
      { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
      { slug: 'programmes', label: 'Programmes', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'project' } },
      { slug: 'platforms', label: 'Platforms', icon: 'server', shows: { kind: 'records', recordType: 'system' } },
      { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
      { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'suppliers',
  },
  { recordTypeNames: instanceRecordTypes.map((type) => type.name) },
)
