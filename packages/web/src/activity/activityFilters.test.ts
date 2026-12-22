import { describe, expect, it } from 'vitest'

import { activityUrl } from './activityApi.ts'
import {
  NO_FILTERS,
  WHO_AGENTS,
  activityQueryFor,
  hasActiveFilters,
  hiddenChangesLabel,
  isAgentChange,
  memberWho,
  startOfDay,
  startOfDayAfter,
  typeLabel,
} from './activityFilters.ts'
import type { ActivityFilters } from './activityFilters.ts'

/** Local-time days, so the expected instants hold in any time zone. */
function localMidnight(year: number, month: number, date: number): string {
  return new Date(year, month - 1, date).toISOString()
}

describe('the day bounds of a window', () => {
  it('starts at local midnight of the day, and ends at local midnight of the next', () => {
    expect(startOfDay('2026-12-05')).toBe(localMidnight(2026, 12, 5))
    expect(startOfDayAfter('2026-12-05')).toBe(localMidnight(2026, 12, 6))
  })

  it('treats an empty day as no bound', () => {
    expect(startOfDay('')).toBeNull()
    expect(startOfDayAfter('')).toBeNull()
  })

  it('refuses a day that does not exist rather than rolling it over', () => {
    expect(() => startOfDay('2027-02-30')).toThrow('Not a calendar day: 2027-02-30')
    expect(() => startOfDayAfter('2026-13-01')).toThrow('Not a calendar day: 2026-13-01')
    expect(() => startOfDay('5 Dec 2026')).toThrow('Not a calendar day: 5 Dec 2026')
  })
})

describe('the request for a page of the feed', () => {
  it('sends no filters for the default feed, the first page', () => {
    expect(activityQueryFor('alpha', NO_FILTERS, null)).toEqual({
      workspaceSlug: 'alpha',
      recordType: null,
      surface: null,
      actorAccountId: null,
      agentsOnly: false,
      from: null,
      to: null,
      cursor: null,
    })
  })

  it('maps each filter to its request field, with the end day included', () => {
    const filters: ActivityFilters = { recordType: 'vendor', surface: 'mcp', who: memberWho('u-2'), from: '2026-12-01', to: '2026-12-05' }

    expect(activityQueryFor('alpha', filters, 'cursor-9')).toEqual({
      workspaceSlug: 'alpha',
      recordType: 'vendor',
      surface: 'mcp',
      actorAccountId: 'u-2',
      agentsOnly: false,
      from: localMidnight(2026, 12, 1),
      to: localMidnight(2026, 12, 6),
      cursor: 'cursor-9',
    })
  })

  it('maps the agents choice to agents only, with no person', () => {
    const query = activityQueryFor('alpha', { ...NO_FILTERS, who: WHO_AGENTS }, null)

    expect(query.agentsOnly).toBe(true)
    expect(query.actorAccountId).toBeNull()
  })

  it('writes the URL with each parameter once, and no parameter for an absent filter', () => {
    const url = activityUrl({
      workspaceSlug: 'alpha beta',
      recordType: 'vendor',
      surface: null,
      actorAccountId: null,
      agentsOnly: true,
      from: '2026-12-01T00:00:00.000Z',
      to: null,
      cursor: 'abc',
    })

    expect(url).toBe('/v1/workspaces/alpha%20beta/activity?type=vendor&agents=true&from=2026-12-01T00%3A00%3A00.000Z&cursor=abc')
  })

  it('writes the bare path when no parameter is set', () => {
    expect(activityUrl({ workspaceSlug: 'alpha', recordType: null, surface: null, actorAccountId: null, agentsOnly: false, from: null, to: null, cursor: null })).toBe(
      '/v1/workspaces/alpha/activity',
    )
  })
})

describe('what a change reads as', () => {
  it('counts an API key or an MCP client as an agent, and a person as not', () => {
    const person = { kind: 'account' as const, accountId: 'u-1', name: 'Sam', credential: null }

    expect(isAgentChange({ actor: person })).toBe(false)
    expect(isAgentChange({ actor: { ...person, kind: 'api_key' } })).toBe(true)
    expect(isAgentChange({ actor: { ...person, kind: 'oauth_grant' } })).toBe(true)
  })

  it('capitalises a record type name for a label', () => {
    expect(typeLabel('vendor')).toBe('Vendor')
  })

  it('says how many changes the drafts rule hides, in the singular and the plural', () => {
    expect(hiddenChangesLabel(1)).toBe('1 change is hidden because it was made while its record was a draft. The count covers whole days in UTC.')
    expect(hiddenChangesLabel(3)).toBe('3 changes are hidden because they were made while their records were drafts. The count covers whole days in UTC.')
  })

  it('knows when a filter is set', () => {
    expect(hasActiveFilters(NO_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...NO_FILTERS, from: '2026-12-01' })).toBe(true)
  })
})
