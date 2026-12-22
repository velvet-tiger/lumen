import type { Role } from '../api/workspaceApi.ts'

/** How each role reads on screen. */
const ROLE_LABELS: Readonly<Record<Role, string>> = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' }

export function roleLabel(role: Role): string {
  return ROLE_LABELS[role]
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** An ISO 8601 time as the person's locale writes it. */
export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso))
}
