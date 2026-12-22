import type { InstanceSections } from '../../instance/sections.ts'

/**
 * The fixture instance's rail. Its slugs and labels differ from any
 * adopter's, so a test cannot pass by matching one. Its group is neutral too,
 * so core tests cover groups as well as sections. Its bookings section shows a
 * screen of the instance's own, which is in `packages/web/src/testing/`.
 */
export const fixtureSections: InstanceSections = {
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
    { slug: 'bookings', label: 'Bookings', icon: 'list-checks', shows: { kind: 'screen', screen: 'bookings' } },
    { slug: 'changes', label: 'Changes', icon: 'activity', shows: { kind: 'activity' } },
    { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
    { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'suppliers',
}
