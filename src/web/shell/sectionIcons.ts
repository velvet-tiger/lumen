import {
  ActivityIcon,
  BookOpenIcon,
  BoxesIcon,
  FileCheckIcon,
  FileTextIcon,
  FolderKanbanIcon,
  ListChecksIcon,
  ScaleIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UsersIcon,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type { SectionIconName } from '../api/sectionsApi.ts'

/**
 * The Lucide icon for each icon name a section may serve. Typed over every
 * name, so a name added to `SECTION_ICON_NAMES` fails the type check until it
 * has an icon here.
 */
export const SECTION_ICONS: Readonly<Record<SectionIconName, LucideIcon>> = {
  'book-open': BookOpenIcon,
  boxes: BoxesIcon,
  'folder-kanban': FolderKanbanIcon,
  server: ServerIcon,
  users: UsersIcon,
  activity: ActivityIcon,
  search: SearchIcon,
  settings: SettingsIcon,
  scale: ScaleIcon,
  'list-checks': ListChecksIcon,
  'shield-check': ShieldCheckIcon,
  'file-check': FileCheckIcon,
  'file-text': FileTextIcon,
}
