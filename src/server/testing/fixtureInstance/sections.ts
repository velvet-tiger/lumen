import { parseInstanceSections } from '../../instance/sections.ts'
import type { InstanceSections } from '../../instance/sections.ts'
import { instanceRecordTypes } from './recordTypes.ts'

export { SECTION_ICON_NAMES, parseInstanceSections } from '../../instance/sections.ts'
export type {
  InstanceGroup,
  InstanceRailEntry,
  InstanceRecordsSection,
  InstanceSection,
  InstanceSections,
  SectionIconName,
} from '../../instance/sections.ts'

/**
 * The fixture instance's rail, which core tests read in place of
 * `src/instance/server/sections.ts`. Its slugs and labels differ from any
 * adopter's, so a test cannot pass by matching one. Its group is neutral too,
 * so core tests cover groups as well as sections.
 */
export const instanceSections: InstanceSections = parseInstanceSections(
  {
    sections: [
      { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
      { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
      { slug: 'agreements', label: 'Agreements', icon: 'file-text', shows: { kind: 'records', recordType: 'contract' } },
      { slug: 'programmes', label: 'Programmes', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'project' } },
      { slug: 'platforms', label: 'Platforms', icon: 'server', shows: { kind: 'records', recordType: 'system' } },
      { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      {
        slug: 'assurance',
        label: 'Assurance',
        sections: [
          { slug: 'rulebooks', label: 'Rulebooks', icon: 'scale', shows: { kind: 'records', recordType: 'framework' } },
          { slug: 'requirements', label: 'Requirements', icon: 'list-checks', shows: { kind: 'records', recordType: 'obligation' } },
          { slug: 'safeguards', label: 'Safeguards', icon: 'shield-check', shows: { kind: 'records', recordType: 'control' } },
          { slug: 'proof', label: 'Proof', icon: 'file-check', shows: { kind: 'records', recordType: 'evidence' } },
        ],
      },
      { slug: 'changes', label: 'Changes', icon: 'activity', shows: { kind: 'activity' } },
      { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
      { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'suppliers',
  },
  { recordTypeNames: instanceRecordTypes.map((type) => type.name) },
)
