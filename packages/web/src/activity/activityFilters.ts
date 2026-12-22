import type { ActivityChange, ActivityQuery } from './activityApi.ts'

/**
 * The feed's filter state, and the rules that turn it into a request and into
 * words. Pure, so the page and its tests agree. An "all" choice is ''.
 */

export interface ActivityFilters {
  /** A record type's name, or '' for every type. */
  readonly recordType: string
  /** A surface, or '' for every surface. */
  readonly surface: string
  /** '' for everyone, `WHO_AGENTS` for agents only, or `memberWho(accountId)` for one person. */
  readonly who: string
  /** A calendar day (YYYY-MM-DD) the window starts on, or '' for the default. */
  readonly from: string
  /** A calendar day (YYYY-MM-DD) the window includes, or '' for the default. */
  readonly to: string
}

export const NO_FILTERS: ActivityFilters = { recordType: '', surface: '', who: '', from: '', to: '' }

export const WHO_EVERYONE = ''
export const WHO_AGENTS = 'agents'

const MEMBER_PREFIX = 'member:'

export function memberWho(accountId: string): string {
  return `${MEMBER_PREFIX}${accountId}`
}

/** The surfaces a person can filter by. `migration` marks backfilled history, so it is not offered. */
export const SURFACE_OPTIONS: readonly string[] = ['ui', 'api', 'mcp', 'cli']

/** The days the date filters take. Outside them a year is still being typed, such as 0002 or 20266. */
export const FILTER_DAY_MIN = '2000-01-01'
export const FILTER_DAY_MAX = '2999-12-31'

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u

interface CalendarDay {
  readonly year: number
  readonly month: number
  readonly date: number
}

/** The parts of a calendar day. A day that does not exist, such as 2027-02-30, is refused rather than rolled over. */
function dayParts(day: string): CalendarDay {
  const match = DAY_PATTERN.exec(day)

  if (match === null) {
    throw new RangeError(`Not a calendar day: ${day}`)
  }

  const parts = { year: Number(match[1]), month: Number(match[2]), date: Number(match[3]) }
  const local = new Date(parts.year, parts.month - 1, parts.date)

  if (local.getMonth() !== parts.month - 1 || local.getDate() !== parts.date) {
    throw new RangeError(`Not a calendar day: ${day}`)
  }

  return parts
}

/** True for no day, or a day the feed can be asked for. The pattern makes the text comparison a date comparison. */
function isUsableDay(day: string): boolean {
  return day === '' || (DAY_PATTERN.test(day) && day >= FILTER_DAY_MIN && day <= FILTER_DAY_MAX)
}

/** What to fix when a date filter cannot be used, or null when both can. */
export function dateProblem(filters: ActivityFilters): string | null {
  const unusable = [...(isUsableDay(filters.from) ? [] : ['From']), ...(isUsableDay(filters.to) ? [] : ['To'])]

  return unusable.length === 0 ? null : `Check ${unusable.join(' and ')}. Enter a date with a year from 2000 to 2999.`
}

/** The first instant of a local calendar day, as ISO 8601 UTC. '' is no day, so the result is null. */
export function startOfDay(day: string): string | null {
  if (day === '') {
    return null
  }

  const { year, month, date } = dayParts(day)

  return new Date(year, month - 1, date).toISOString()
}

/** The first instant after a local calendar day. A window that ends here includes the whole day. */
export function startOfDayAfter(day: string): string | null {
  if (day === '') {
    return null
  }

  const { year, month, date } = dayParts(day)

  return new Date(year, month - 1, date + 1).toISOString()
}

/** The request for one page of the feed under these filters. `cursor` is null for the first page. */
export function activityQueryFor(workspaceSlug: string, filters: ActivityFilters, cursor: string | null): ActivityQuery {
  return {
    workspaceSlug,
    recordType: filters.recordType === '' ? null : filters.recordType,
    surface: filters.surface === '' ? null : filters.surface,
    actorAccountId: filters.who.startsWith(MEMBER_PREFIX) ? filters.who.slice(MEMBER_PREFIX.length) : null,
    agentsOnly: filters.who === WHO_AGENTS,
    from: startOfDay(filters.from),
    to: startOfDayAfter(filters.to),
    cursor,
  }
}

export function hasActiveFilters(filters: ActivityFilters): boolean {
  return filters.recordType !== '' || filters.surface !== '' || filters.who !== '' || filters.from !== '' || filters.to !== ''
}

/** True when a change came through an API key or an MCP client, which act for a person. */
export function isAgentChange(change: Pick<ActivityChange, 'actor'>): boolean {
  return change.actor.kind === 'api_key' || change.actor.kind === 'oauth_grant'
}

/** A record type's name with its first letter capitalised, for a filter or a row. */
export function typeLabel(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

const ACTION_LABELS: Readonly<Record<ActivityChange['action'], string>> = {
  created: 'Created',
  updated: 'Updated',
  reverted: 'Reverted',
  archived: 'Archived',
  restored: 'Restored',
  external_ref_added: 'External reference added',
  external_ref_removed: 'External reference removed',
}

/** What a change did, in words. */
export function actionLabel(action: ActivityChange['action']): string {
  return ACTION_LABELS[action]
}

/** What a viewer is told about changes hidden from them: those made while their record was a draft. The server counts whole UTC days, so the words say so. */
export function hiddenChangesLabel(count: number): string {
  return count === 1
    ? '1 change is hidden because it was made while its record was a draft. The count covers whole days in UTC.'
    : `${count} changes are hidden because they were made while their records were drafts. The count covers whole days in UTC.`
}
