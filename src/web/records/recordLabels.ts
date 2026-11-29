import { humanise } from './fieldControls.ts'

/**
 * How record values read on screen. Statuses and classifications come from
 * the types API as machine names, such as `personal_information`; they read
 * as words here, so no type needs its own labels.
 */

export function statusLabel(status: string): string {
  return humanise(status)
}

export function classificationLabel(classification: string): string {
  return humanise(classification)
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** A `YYYY-MM-DD` date, in the person's locale. Read as UTC, as the server stores it. */
export function formatCalendarDate(date: string): string {
  return dateFormat.format(new Date(`${date}T00:00:00Z`))
}

/** An ISO 8601 time, in the person's locale. */
export function formatTime(iso: string): string {
  return timeFormat.format(new Date(iso))
}

/** What the owner column shows for an owner the person cannot read. */
export const HIDDEN_OWNER_LABEL = 'A person you cannot see'

/** How a record the person cannot see reads at the end of a link: its workspace, and nothing else. */
export function restrictedRecordLabel(workspaceName: string): string {
  return `Restricted record in ${workspaceName}`
}
