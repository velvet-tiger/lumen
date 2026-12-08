import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { withDefaultLayout } from '../testing/recordTypes.ts'

/**
 * The search box in the shell and the search section's results page
 * (VEL-538), against a stubbed API with the test rail.
 */

const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

const alpha = { id: 'ws-1', slug: 'alpha', name: 'Alpha' }
const beta = { id: 'ws-2', slug: 'beta', name: 'Beta' }

function suggestion(id: string, title: string, type: string, workspace = alpha) {
  return { id, workspace, type, title, status: 'active', archived: false }
}

function result(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    ...suggestion(id, title, 'vendor'),
    owner: { id: 'p-1', name: 'Robin Owner' },
    tags: ['Finance'],
    updatedAt: '2026-11-01T02:00:00.000Z',
    snippet: [
      { text: 'Book travel through ', match: false },
      { text: 'Acme', match: true },
      { text: ' <b>before</b> you fly.', match: false },
    ],
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The search box in the top bar. Every screen width has the one box. */
function searchBox(): HTMLElement {
  return screen.getByRole('combobox', { name: 'Search' })
}

describe('the search box (VEL-538)', () => {
  it('offers suggestions as you type, moves through them with the arrow keys, and opens the chosen record', async () => {
    const api = stubApi({
      'GET /v1/search/suggest': () =>
        Response.json({ suggestions: [suggestion('v-1', 'Acme Hosting', 'vendor'), suggestion('s-1', 'Acme Portal', 'system', beta)] }),
      'GET /v1/workspaces/beta/records/s-1': () => refusal(404, 'not_found'),
    })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })
    const box = searchBox()

    expect(box).toHaveAttribute('aria-expanded', 'false')
    await user.type(box, 'acm')

    const list = await screen.findByRole('listbox', { name: 'Suggestions' })
    expect(box).toHaveAttribute('aria-expanded', 'true')
    expect(box).toHaveAttribute('aria-controls', list.id)
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['Acme HostingVendor in Alpha', 'Acme PortalSystem in Beta'])
    expect(screen.getByText('2 suggestions.')).toBeInTheDocument()
    // Asked once the typing paused, for the whole text, with no workspace: suggestions come from every workspace.
    expect(api.sent('GET', '/v1/search/suggest').map((request) => request.query)).toContain('q=acm')

    await user.keyboard('{ArrowDown}{ArrowDown}')
    const second = within(list).getByRole('option', { name: /Acme Portal/u })
    expect(second).toHaveAttribute('aria-selected', 'true')
    expect(box).toHaveAttribute('aria-activedescendant', second.id)

    await user.keyboard('{Enter}')

    expect(router.state.location.pathname).toBe('/w/beta/systems/s-1')
    expect(box).toHaveValue('')
  })

  it('opens the results page on Enter with no suggestion chosen, and closes the list then clears the text on Escape', async () => {
    stubApi({
      'GET /v1/search/suggest': () => Response.json({ suggestions: [suggestion('v-1', 'Acme Hosting', 'vendor')] }),
      'GET /v1/search': () => Response.json({ results: [], nextCursor: null }),
    })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })
    const box = searchBox()

    await user.type(box, 'acme')
    await screen.findByRole('listbox', { name: 'Suggestions' })

    await user.keyboard('{Escape}')
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box).toHaveValue('acme')
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')

    await user.type(box, 'acme hosting{Enter}')

    expect(router.state.location.pathname).toBe('/w/alpha/search')
    expect(router.state.location.search).toBe('?q=acme+hosting')
  })

  it('opens a suggestion with a click', async () => {
    stubApi({
      'GET /v1/search/suggest': () => Response.json({ suggestions: [suggestion('v-1', 'Acme Hosting', 'vendor')] }),
      'GET /v1/workspaces/alpha/records/v-1': () => refusal(404, 'not_found'),
    })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })

    await user.type(searchBox(), 'acme')
    await user.click(await screen.findByRole('option', { name: /Acme Hosting/u }))

    expect(router.state.location.pathname).toBe('/w/alpha/vendors/v-1')
  })

  it('waits for typing to pause, and never lets a slow answer for earlier text replace the answer for the latest', async () => {
    const answers = new Map<string, (response: Response) => void>()
    const api = stubApi({
      'GET /v1/search/suggest': (request) =>
        new Promise<Response>((resolve) => {
          answers.set(new URLSearchParams(request.query).get('q') ?? '', resolve)
        }),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })
    const box = searchBox()

    await user.type(box, 'ac')
    await waitFor(() => expect(answers.has('ac')).toBe(true))
    // Typed without a pause, so "a" was never asked for.
    expect(api.sent('GET', '/v1/search/suggest').map((request) => request.query)).toEqual(['q=ac'])

    await user.type(box, 'me')
    await waitFor(() => expect(answers.has('acme')).toBe(true))

    // The read for "ac" was aborted when the text changed.
    const calls = (fetch as Mock<typeof fetch>).mock.calls.filter(([input]) => String(input).startsWith('/v1/search/suggest'))
    expect(calls.map(([input, init]) => [String(input), init?.signal?.aborted])).toEqual([
      ['/v1/search/suggest?q=ac', true],
      ['/v1/search/suggest?q=acme', false],
    ])

    answers.get('acme')?.(Response.json({ suggestions: [suggestion('v-1', 'Acme Hosting', 'vendor')] }))
    answers.get('ac')?.(Response.json({ suggestions: [suggestion('v-9', 'Accounts Old', 'vendor')] }))

    const list = await screen.findByRole('listbox', { name: 'Suggestions' })
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['Acme HostingVendor in Alpha'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText('Accounts Old')).not.toBeInTheDocument()
  })

  it('takes at most 200 characters, as the search does', async () => {
    stubApi({})
    renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(searchBox()).toHaveAttribute('maxlength', '200')
  })

  it('does not search when Enter ends an IME composition', async () => {
    stubApi({ 'GET /v1/search/suggest': () => Response.json({ suggestions: [] }) })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })
    const box = searchBox()

    await user.type(box, 'kanji')
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })

    expect(router.state.location.pathname).toBe('/w/alpha/settings')
    expect(box).toHaveValue('kanji')
  })

  it('keeps the search box in the top bar, outside the navigation drawer, and Escape in the box leaves the page alone', async () => {
    stubApi({ 'GET /v1/search/suggest': () => Response.json({ suggestions: [suggestion('v-1', 'Acme Hosting', 'vendor')] }) })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await user.click(await screen.findByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog')

    expect(within(drawer).queryByRole('combobox', { name: 'Search' })).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    const box = within(screen.getByRole('banner')).getByRole('combobox', { name: 'Search' })
    await user.type(box, 'acme')
    await screen.findByRole('listbox', { name: 'Suggestions' })
    await user.keyboard('{Escape}')

    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box).toHaveValue('acme')
    expect(router.state.location.pathname).toBe('/w/alpha/settings')
  })

  it('says when suggestions could not load', async () => {
    stubApi({ 'GET /v1/search/suggest': () => refusal(429, 'rate_limited') })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')
    await screen.findByRole('navigation', { name: 'Alpha sections' })

    await user.type(searchBox(), 'acme')

    expect(await screen.findByText('Could not load suggestions: Too many requests. Wait a minute and try again.')).toBeInTheDocument()
  })
})

describe('the search results page (VEL-538)', () => {
  it('asks for nothing until there is something to search for', async () => {
    const api = stubApi({})
    renderApp(fakeSessionSource({ session }), '/w/alpha/search')

    expect(await screen.findByRole('heading', { level: 1, name: 'Search' })).toBeInTheDocument()
    expect(screen.getByText(/Type what you are looking for/u)).toBeInTheDocument()
    expect(api.requests).toEqual([])
  })

  it('shows each result with where it lives, its owner and tags, and the matched words marked as text', async () => {
    const api = stubApi({
      'GET /v1/search': () =>
        Response.json({
          results: [
            result('v-1', 'Acme Hosting'),
            result('x-1', 'Acme Gadget', { type: 'gadget', workspace: beta, owner: { id: 'p-2', name: null }, tags: [], archived: true, snippet: [] }),
          ],
          nextCursor: null,
        }),
    })
    renderApp(fakeSessionSource({ session }), '/w/alpha/search?q=acme')

    const list = await screen.findByRole('list', { name: 'Results' })
    const [first, second] = within(list).getAllByRole('listitem')

    if (first === undefined || second === undefined) {
      throw new Error('Expected two results.')
    }

    expect(within(first).getByRole('link', { name: 'Acme Hosting' })).toHaveAttribute('href', '/w/alpha/vendors/v-1')
    expect(first).toHaveTextContent('Vendor in Alpha. Owner: Robin Owner. Tags: Finance.')
    const mark = first.querySelector('mark')
    expect(mark?.textContent).toBe('Acme')
    // Text from the server is shown as text, never read as HTML.
    expect(first.querySelector('b')).toBeNull()
    expect(first).toHaveTextContent('<b>before</b> you fly.')

    // A type no section lists has no screen: the title is plain text.
    expect(within(second).queryByRole('link')).toBeNull()
    expect(second).toHaveTextContent('Gadget in Beta. Owner: A person you cannot see. Tags: None.')
    expect(within(second).getByText('Archived')).toBeInTheDocument()

    expect(api.sent('GET', '/v1/search').map((request) => request.query)).toContain('q=acme')
  })

  it('keeps the filters in the URL and sends them with the search', async () => {
    const api = stubApi({
      'GET /v1/search': () => Response.json({ results: [], nextCursor: null }),
      'GET /v1/record-types/vendor': () =>
        Response.json(withDefaultLayout({
          type: {
            name: 'vendor',
            statuses: ['active', 'ended'],
            reviewIntervalMonths: 12,
            reviewIntervalField: null,
            hasClassification: true,
            fixedClassification: null,
            ownerRequired: true,
            links: [],
            sortableDateFields: [],
            defaultSort: 'updated',
            listColumns: [],
            hiddenStatuses: ['ended'],
            editorOnlyStatuses: [],
            bodyRequired: false,
            acceptsAttachments: true,
            externalRefs: [],
            fieldsSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
          classifications: ['internal'],
        })),
      'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [{ id: 't-1', workspaceId: 'ws-1', name: 'Finance', archived: false, records: 1, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }] }),
    })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/search?q=acme')

    expect(await screen.findByText('Nothing matches “acme”.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace' }), 'alpha')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'vendor')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Status' }), 'ended')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Tag' }), 'Finance')
    await user.click(screen.getByRole('checkbox', { name: 'Include archived' }))

    const expected = 'q=acme&workspace=alpha&type=vendor&status=ended&tag=Finance&includeArchived=true'
    await waitFor(() => expect(router.state.location.search).toBe(`?${expected}`))
    await waitFor(() => expect(api.sent('GET', '/v1/search').map((request) => request.query)).toContain(expected))

    // Changing the workspace drops a tag, which belongs to one workspace.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace' }), '')
    await waitFor(() => expect(router.state.location.search).toBe('?q=acme&type=vendor&status=ended&includeArchived=true'))
  })

  it('searches again for new text, and loads more with the cursor', async () => {
    const api = stubApi({
      'GET /v1/search': (request) => {
        const params = new URLSearchParams(request.query)

        if (params.get('cursor') === 'page-2') {
          return Response.json({ results: [result('v-3', 'Beacon Three')], nextCursor: null })
        }

        return params.get('q') === 'beacon'
          ? Response.json({ results: [result('v-2', 'Beacon Two')], nextCursor: 'page-2' })
          : Response.json({ results: [result('v-1', 'Acme Hosting')], nextCursor: null })
      },
    })
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/search?q=acme')

    expect(await screen.findByRole('link', { name: 'Acme Hosting' })).toBeInTheDocument()

    const text = screen.getByRole('searchbox', { name: 'Search for' })
    await user.clear(text)
    await user.type(text, 'beacon')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByRole('link', { name: 'Beacon Two' })).toBeInTheDocument()
    expect(router.state.location.search).toBe('?q=beacon')

    await user.click(screen.getByRole('button', { name: 'Load more' }))

    expect(await screen.findByRole('link', { name: 'Beacon Three' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Beacon Two' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()
    expect(api.sent('GET', '/v1/search').map((request) => request.query)).toContain('q=beacon&cursor=page-2')
  })

  it('shows a record once when it comes again on a later page', async () => {
    stubApi({
      'GET /v1/search': (request) =>
        new URLSearchParams(request.query).get('cursor') === 'page-2'
          ? Response.json({ results: [result('v-2', 'Acme Two'), result('v-3', 'Acme Three')], nextCursor: null })
          : Response.json({ results: [result('v-1', 'Acme One'), result('v-2', 'Acme Two')], nextCursor: 'page-2' }),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/search?q=acme')

    await user.click(await screen.findByRole('button', { name: 'Load more' }))

    expect(await screen.findByRole('link', { name: 'Acme Three' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Results' })
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual(['Acme One', 'Acme Two', 'Acme Three'])
  })

  it('explains a refused search', async () => {
    stubApi({ 'GET /v1/search': () => refusal(422, 'tag_invalid') })
    renderApp(fakeSessionSource({ session }), '/w/alpha/search?q=acme&workspace=alpha&tag=Nope')

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not search: That workspace has no tag of that name.')
  })
})
