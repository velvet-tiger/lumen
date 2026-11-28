import { BookOpenIcon, BoxesIcon, FolderKanbanIcon, SearchIcon, ServerIcon, SettingsIcon, UsersIcon } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

/**
 * The areas of a workspace, in rail order (plan §7.1). The slug is the URL
 * segment after the workspace: `/w/:workspaceSlug/:section`.
 */
export type Section = {
  readonly slug: string
  readonly label: string
  readonly icon: LucideIcon
}

export const sections: readonly Section[] = [
  { slug: 'handbook', label: 'Handbook', icon: BookOpenIcon },
  { slug: 'vendors', label: 'Vendors', icon: BoxesIcon },
  { slug: 'projects', label: 'Projects', icon: FolderKanbanIcon },
  { slug: 'systems', label: 'Systems', icon: ServerIcon },
  { slug: 'people', label: 'People', icon: UsersIcon },
  { slug: 'search', label: 'Search', icon: SearchIcon },
  // Members and invitations. Every member sees it; only owners change anything.
  { slug: 'settings', label: 'Settings', icon: SettingsIcon },
]

/**
 * The section with a screen of its own. Sections that list records are
 * mapped to their type in `records/recordSections.ts`; the rest are
 * placeholders until their L1 work lands.
 */
export const settingsSectionSlug = 'settings'

/** The section a person lands on when they open a workspace. */
export const defaultSectionSlug = 'handbook'

/** The section with this slug, or undefined for an unknown one. */
export function findSection(slug: string | undefined): Section | undefined {
  return sections.find((section) => section.slug === slug)
}

/** The URL of one section in one workspace. */
export function sectionPath(workspaceSlug: string, sectionSlug: string): string {
  return `/w/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(sectionSlug)}`
}
