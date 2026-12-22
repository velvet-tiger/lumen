import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ServedSection, ServedSections } from '../api/sectionsApi.ts'
import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'

/**
 * The activity feed screen (VEL-551): what a person sees for each change, the
 * drafts notice, the filters and loading older changes. The fake API answers
 * the feed, members and record types by path, and reads the query to tell pages apart.
 */

const activitySection: ServedSection = { slug: 'activity', label: 'Activity', icon: 'activity', shows: { kind: 'activity' } }
const railWithActivity: ServedSections = { ...testRail, sections: [...testRail.sections, activitySection] }

const session: Session = {
  account: { name: 'Viewer Person', email: 'viewer@example.invalid' },
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'viewer' }],
  canViewAuditLog: false,
  platformAdmin: false,
}

const WINDOW = { from: '2026-11-28T00:00:00.000Z', to: '2026-12-05T00:00:00.000Z' }
const FEED = '/v1/workspaces/alpha/activity'

const members = {
  members: [{ accountId: 'u-2', name: 'Ada Member', email: 'ada@example.invalid', role: 'editor', joinedAt: '2026-01-01T00:00:00.000Z' }],
}
const types = { types: [{ name: 'page' }, { name: 'system' }, { name: 'vendor' }] }

function changeJson(overrides: Record<string, unknown>) {
  return {
    recordId: 'v-1',
    recordType: 'vendor',
    action: 'updated',
    revision: 1,
    title: 'Acme cloud',
    status: 'current',
    archived: false,
    createdAt: '2026-12-04T10:00:00.000Z',
    actor: { kind: 'account', accountId: 'u-1', name: 'Sam Example', credential: null },
    surface: 'ui',
    summary: null,
    sources: [],
    revertedFrom: null,
    redactedAt: null,
    ...overrides,
  }
}

const acmeChange = changeJson({
  revision: 3,
  summary: 'Renamed the vendor',
  sources: ['https://example.com/contract', 'Ticket LIN-12'],
})

const ledgerChange = changeJson({
  recordId: 's-1',
  recordType: 'system',
  title: 'Ledger API',
  status: 'live',
  surface: 'api',
  actor: { kind: 'api_key', accountId: 'u-1', name: 'Sam Example', credential: { kind: 'api_key', name: 'Laptop agent', deleted: false } },
})

function feedJson(changes: readonly unknown[], extra: { readonly nextCursor?: string | null; readonly hiddenCount?: number } = {}) {
  return { changes, nextCursor: extra.nextCursor ?? null, hiddenCount: extra.hiddenCount ?? 0, window: WINDOW }
}

/** Stubs the three reads the screen makes. `feed` answers the feed, given the query string. */
function stubFeed(feed: (query: string) => Response) {
  return stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json(members),
    'GET /v1/record-types': () => Response.json(types),
    [`GET ${FEED}`]: (request) => feed(request.query),
  })
}

function renderFeed() {
  return renderApp(fakeSessionSource({ session }), '/w/alpha/activity', undefined, fakeSectionsSource({ rail: railWithActivity }))
}

/** The Type filter is the first of the page's three menus, in the order the screen draws them. */
function typeFilter(): HTMLElement {
  const [select] = within(screen.getByRole('group', { name: 'Filter changes' })).getAllByRole('combobox')

  if (select === undefined) {
    throw new Error('The activity filters have no Type menu')
  }

  return select
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the activity feed screen', () => {
  it('shows each change with its record, who made it, any agent that acted, its surface and its sources', async () => {
    stubFeed(() => Response.json(feedJson([acmeChange, ledgerChange])))
    renderFeed()

    expect(await screen.findByRole('link', { name: 'Acme cloud' })).toHaveAttribute('href', '/w/alpha/vendors/v-1')
    expect(screen.getByRole('link', { name: 'Ledger API' })).toHaveAttribute('href', '/w/alpha/systems/s-1')
    expect(screen.getByText('Sam Example · Web UI')).toBeInTheDocument()
    expect(screen.getByText('Sam Example, via key Laptop agent · API')).toBeInTheDocument()
    expect(screen.getByText('Agent')).toBeInTheDocument()
    expect(screen.getByText('Revision 3')).toBeInTheDocument()
    expect(screen.getByText('Renamed the vendor')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://example.com/contract' })).toHaveAttribute('href', 'https://example.com/contract')
    expect(screen.getByText('Ticket LIN-12')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Ticket LIN-12' })).toBeNull()
  })

  it('says what each change did, so one with no summary still reads as something', async () => {
    const added = changeJson({ recordId: 'v-2', title: 'Beta hosting', action: 'external_ref_added' })
    const created = changeJson({ recordId: 'v-3', title: 'Gamma mail', action: 'created' })
    stubFeed(() => Response.json(feedJson([added, created])))
    renderFeed()

    expect((await screen.findByRole('link', { name: 'Beta hosting' })).closest('li')).toHaveTextContent('External reference added')
    expect(screen.getByRole('link', { name: 'Gamma mail' }).closest('li')).toHaveTextContent('Created')
  })

  it('says when a platform admin removed the content of a revision (ADR-0021)', async () => {
    stubFeed(() => Response.json(feedJson([changeJson({ title: 'Removed', redactedAt: '2026-12-04T12:00:00.000Z' })])))
    renderFeed()

    expect(await screen.findByText(/^Content removed on .+ by a platform admin\.$/u)).toBeInTheDocument()
  })

  it('says how many changes are hidden because they were made while their records were drafts', async () => {
    stubFeed(() => Response.json(feedJson([acmeChange], { hiddenCount: 2 })))
    renderFeed()

    expect(await screen.findByText('2 changes are hidden because they were made while their records were drafts. The count covers whole days in UTC.')).toBeInTheDocument()
  })

  it('shows an empty window as empty', async () => {
    stubFeed(() => Response.json(feedJson([])))
    renderFeed()

    expect(await screen.findByText('No changes in this window.')).toBeInTheDocument()
  })

  it('shows the reason when the feed refuses the request', async () => {
    stubFeed(() => refusal(400, 'invalid_window'))
    renderFeed()

    expect(
      await screen.findByText('Check the dates. From must be before To, and the two can be at most a year apart. With no To, the feed ends now.'),
    ).toBeInTheDocument()
  })

  it('asks for the feed again with the type filter when the type changes', async () => {
    const api = stubFeed(() => Response.json(feedJson([])))
    const { user } = renderFeed()
    await screen.findByText('No changes in this window.')

    await user.selectOptions(typeFilter(), 'vendor')

    await waitFor(() => expect(api.sent('GET', FEED).at(-1)?.query).toContain('type=vendor'))
  })

  it('sends each filter, and Clear filters removes them all', async () => {
    const api = stubFeed(() => Response.json(feedJson([])))
    const { user } = renderFeed()
    await screen.findByText('No changes in this window.')
    const sent = () => Object.fromEntries(new URLSearchParams(api.sent('GET', FEED).at(-1)?.query))
    const from = new Date(2026, 11, 1).toISOString()
    const to = new Date(2026, 11, 6).toISOString()

    await user.selectOptions(screen.getByLabelText('Surface'), 'mcp')
    await waitFor(() => expect(sent()).toEqual({ surface: 'mcp' }))

    await user.selectOptions(screen.getByLabelText('Who'), 'Agents only')
    await waitFor(() => expect(sent()).toEqual({ surface: 'mcp', agents: 'true' }))

    await user.selectOptions(screen.getByLabelText('Who'), await screen.findByRole('option', { name: 'Ada Member' }))
    await waitFor(() => expect(sent()).toEqual({ surface: 'mcp', actor: 'u-2' }))

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } })
    await waitFor(() => expect(sent()).toEqual({ surface: 'mcp', actor: 'u-2', from }))

    // The whole of the To day is in the window.
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-05' } })
    await waitFor(() => expect(sent()).toEqual({ surface: 'mcp', actor: 'u-2', from, to }))

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(sent()).toEqual({}))
    expect(screen.getByLabelText('From')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it.each(['20266-12-01', '0002-12-01'])('asks for nothing while a date holds an unfinished year (%s), and recovers', async (value) => {
    const api = stubFeed(() => Response.json(feedJson([acmeChange])))
    renderFeed()
    await screen.findByRole('link', { name: 'Acme cloud' })
    const before = api.sent('GET', FEED).length

    fireEvent.change(screen.getByLabelText('From'), { target: { value } })

    expect(await screen.findByText('Check From. Enter a date with a year from 2000 to 2999.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Acme cloud' })).toBeNull()
    expect(api.sent('GET', FEED)).toHaveLength(before)

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } })

    expect(await screen.findByRole('link', { name: 'Acme cloud' })).toBeInTheDocument()
    expect(screen.queryByText(/^Check From/u)).toBeNull()
  })

  it('shows no line about hidden changes when the server gives no count', async () => {
    stubFeed(() => Response.json({ ...feedJson([acmeChange]), hiddenCount: null }))
    renderFeed()

    await screen.findByRole('link', { name: 'Acme cloud' })
    expect(screen.queryByText(/hidden/u)).toBeNull()
  })

  it('loads older changes with the cursor the last page gave, in the same window', async () => {
    const olderChange = changeJson({ recordId: 'o-1', title: 'Older ticket', createdAt: '2026-12-01T10:00:00.000Z' })
    const api = stubFeed((query) =>
      query.includes('cursor=') ? Response.json(feedJson([olderChange])) : Response.json(feedJson([acmeChange], { nextCursor: 'cursor-2' })),
    )
    const { user } = renderFeed()
    await screen.findByRole('link', { name: 'Acme cloud' })

    await user.click(screen.getByRole('button', { name: 'Load older changes' }))

    expect(await screen.findByRole('link', { name: 'Older ticket' })).toBeInTheDocument()
    const older = api.sent('GET', FEED).at(-1)
    expect(older?.query).toContain('cursor=cursor-2')
    expect(older?.query).toContain(`from=${encodeURIComponent(WINDOW.from)}`)
    expect(older?.query).toContain(`to=${encodeURIComponent(WINDOW.to)}`)
    expect(screen.getByRole('link', { name: 'Acme cloud' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load older changes' })).toBeNull()
  })
})
