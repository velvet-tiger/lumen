import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import type { FakeApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { withDefaultLayout } from '../testing/recordTypes.ts'

/**
 * The handbook screens (VEL-533): the tree on the Arrange screen, its
 * keyboard moves and their refusals, the tag filter, the parent picker on a
 * new page, and a page's breadcrumb. Also the landing on the first page and
 * the page tree in the sidebar (VEL-715). Dragging is not driven here: jsdom has no layout for dnd-kit
 * to measure. The move a drop sends is tested in `treeMoves.test.ts`.
 */

const session: Session = {
  account: { name: 'Editor Person', email: 'editor@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

function handbookPage(id: string, parentId: string | null, overrides: Record<string, unknown> = {}) {
  return { id, title: `Page ${id}`, slug: id, status: 'published', kind: null, parentId, detached: false, archived: false, revision: 2, tags: [], ...overrides }
}

// Page a
//   Page a1
//   Page a2
// Page b (a draft)
const pages = [handbookPage('a', null, { kind: 'policy' }), handbookPage('a1', 'a'), handbookPage('a2', 'a'), handbookPage('b', null, { status: 'draft' })]

const pageType = {
  type: {
    name: 'page',
    statuses: ['draft', 'published'],
    reviewIntervalMonths: 12,
    reviewIntervalField: null,
    hasClassification: true,
    fixedClassification: null,
    ownerRequired: true,
    links: [],
    sortableDateFields: [],
    defaultSort: 'updated',
    listColumns: ['kind'],
    hiddenStatuses: [],
    editorOnlyStatuses: ['draft'],
    bodyRequired: true,
    acceptsAttachments: true,
    externalRefs: [],
    fieldsSchema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['policy', 'guide'], title: 'Kind' } },
      additionalProperties: false,
    },
  },
  classifications: ['none', 'internal'],
}

const candidates = [{ id: 'person-1', title: 'Alex Example', workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha' } }]

function record(id: string) {
  return {
    id,
    workspaceId: 'ws-1',
    type: 'page',
    title: `Page ${id}`,
    slug: id,
    status: 'published',
    ownerId: 'person-1',
    body: '# Text',
    fields: {},
    classification: 'internal',
    reviewBy: null,
    revision: 2,
    archivedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    tags: [],
  }
}

function handbookApi(slug = 'alpha', tree: readonly unknown[] = pages): FakeApi {
  return stubApi({
    [`GET /v1/workspaces/${slug}/handbook`]: () => Response.json({ pages: tree, truncated: false }),
    [`GET /v1/workspaces/${slug}/tags`]: () =>
      Response.json({
        tags: [{ id: 'tag-garden', workspaceId: 'ws-1', name: 'Gardening', archived: false, records: 1, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
      }),
    'GET /v1/record-types/page': () => Response.json(withDefaultLayout(pageType)),
    'GET /v1/record-types': () => Response.json({ types: [{ name: 'page' }] }),
    [`GET /v1/workspaces/${slug}/owner-candidates`]: () => Response.json({ candidates }),
    [`GET /v1/workspaces/${slug}/records/a`]: () => Response.json({ record: record('a') }),
    [`GET /v1/workspaces/${slug}/records/a/links`]: () => Response.json({ outgoing: [], incoming: [], truncated: false }),
    [`GET /v1/workspaces/${slug}/records/a1`]: () => Response.json({ record: record('a1') }),
    [`GET /v1/workspaces/${slug}/records/a1/links`]: () => Response.json({ outgoing: [], incoming: [], truncated: false }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function treeList(): Promise<HTMLElement> {
  return screen.findByRole('list', { name: 'Handbook pages' })
}

describe('the handbook tree', () => {
  it('nests pages, marks drafts, and links each page and a new child page', async () => {
    handbookApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    const tree = await treeList()

    const a1 = within(tree).getByRole('link', { name: 'Page a1' })
    expect(a1).toHaveAttribute('href', '/w/alpha/handbook/a1')
    // a1 sits in the list nested under a.
    expect(a1.closest('ul')).not.toBe(tree)
    expect(within(tree).getByText('Draft')).toBeInTheDocument()
    expect(within(tree).getByText('Policy')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New child page under Page a' })).toHaveAttribute('href', '/w/alpha/handbook/new?parent=a')
    expect(screen.getByRole('link', { name: 'New page' })).toHaveAttribute('href', '/w/alpha/handbook/new')
    expect(screen.getByRole('link', { name: 'Show as a list' })).toHaveAttribute('href', '/w/alpha/handbook?view=list')
  })

  it('shows a viewer no controls', async () => {
    handbookApi('beta')
    renderApp(fakeSessionSource({ session }), '/w/beta/handbook?view=arrange')
    await treeList()

    expect(screen.queryByRole('button', { name: /Move|Drag/u })).toBeNull()
    expect(screen.queryByRole('link', { name: /New/u })).toBeNull()
  })

  it('sends the right move for up, down, indent and outdent, with the page’s revision', async () => {
    const api = handbookApi()
    const moved = (body: unknown) => api.sent('POST', '/v1/workspaces/alpha/handbook/a2/move').some((request) => JSON.stringify(request.body) === JSON.stringify(body))
    api.on('POST', '/v1/workspaces/alpha/handbook/a2/move', () => Response.json({ page: handbookPage('a2', 'a', { revision: 3 }) }))
    api.on('POST', '/v1/workspaces/alpha/handbook/b/move', () => Response.json({ page: handbookPage('b', 'a', { revision: 3 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()

    expect(screen.getByRole('button', { name: 'Move Page a up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move Page a out, after its parent' })).toBeDisabled()

    api.on('POST', '/v1/workspaces/alpha/handbook/a1/move', () => Response.json({ page: handbookPage('a1', 'a', { revision: 3 }) }))
    await user.click(screen.getByRole('button', { name: 'Move Page a1 down' }))
    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/alpha/handbook/a1/move').at(-1)?.body).toEqual({ parentId: 'a', beforeId: null }))
    await user.click(await screen.findByRole('button', { name: 'Move Page a2 up' }))
    await waitFor(() => expect(moved({ parentId: 'a', beforeId: 'a1' })).toBe(true))
    await user.click(await screen.findByRole('button', { name: 'Move Page a2 in, under the page above' }))
    await waitFor(() => expect(moved({ parentId: 'a1', beforeId: null })).toBe(true))
    await user.click(await screen.findByRole('button', { name: 'Move Page a2 out, after its parent' }))
    await waitFor(() => expect(moved({ parentId: null, beforeId: 'b' })).toBe(true))
    await user.click(await screen.findByRole('button', { name: 'Move Page b in, under the page above' }))
    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/alpha/handbook/b/move').at(-1)?.body).toEqual({ parentId: 'a', beforeId: null }))

    expect(api.sent('POST', '/v1/workspaces/alpha/handbook/a2/move').at(0)?.headers['if-match']).toBe('"2"')
    expect(await screen.findByText('Moved Page b.')).toBeInTheDocument()
  })

  it('keeps every move control off until the tree has reloaded after a move', async () => {
    const api = handbookApi()
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    api.on('POST', '/v1/workspaces/alpha/handbook/a1/move', () => Response.json({ page: handbookPage('a1', 'a', { revision: 3 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()
    // From now on the tree's reload waits until the test lets it go.
    api.on('GET', '/v1/workspaces/alpha/handbook', async () => {
      await held
      return Response.json({ pages: pages.map((p) => ({ ...p, revision: 3 })), truncated: false })
    })

    await user.click(screen.getByRole('button', { name: 'Move Page a1 down' }))
    await screen.findByText('Moved Page a1.')

    expect(screen.getByRole('button', { name: 'Move Page a2 up' })).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move Page a2 up' })).toBeEnabled())
    api.on('POST', '/v1/workspaces/alpha/handbook/a2/move', () => Response.json({ page: handbookPage('a2', 'a', { revision: 4 }) }))
    await user.click(screen.getByRole('button', { name: 'Move Page a2 up' }))
    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/alpha/handbook/a2/move').at(-1)?.headers['if-match']).toBe('"3"'))
  })

  it('says so and reloads the tree when someone else changed the page first', async () => {
    const api = handbookApi()
    api.on('POST', '/v1/workspaces/alpha/handbook/a1/move', () => Response.json({ error: 'stale', page: handbookPage('a1', 'a', { revision: 9 }) }, { status: 409 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()
    const reads = api.sent('GET', '/v1/workspaces/alpha/handbook').length

    await user.click(screen.getByRole('button', { name: 'Move Page a1 down' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed the handbook first')
    await waitFor(() => expect(api.sent('GET', '/v1/workspaces/alpha/handbook').length).toBeGreaterThan(reads))
  })

  it('shows a readable message for a refused move', async () => {
    const api = handbookApi()
    api.on('POST', '/v1/workspaces/alpha/handbook/a1/move', () => refusal(422, 'page_cycle'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()

    await user.click(screen.getByRole('button', { name: 'Move Page a1 down' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('A page cannot go under itself')
  })

  it('switches to a flat list of the pages with one tag', async () => {
    const api = handbookApi()
    api.on('GET', '/v1/workspaces/alpha/handbook', (request) =>
      Response.json({ pages: new URLSearchParams(request.query).get('tag') === 'tag-garden' ? [handbookPage('a2', 'a')] : pages, truncated: false }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()

    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tag' }), 'tag-garden')

    const main = screen.getByRole('main')
    expect(await within(main).findByRole('link', { name: 'Page a2' })).toBeInTheDocument()
    expect(within(main).queryByRole('list', { name: 'Handbook pages' })).toBeNull()
    expect(within(main).queryByRole('link', { name: 'Page a' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Move/u })).toBeNull()
  })

  it('offers a detached page only a move to the top', async () => {
    const api = handbookApi('alpha', [handbookPage('a', null), handbookPage('x', null, { detached: true })])
    api.on('POST', '/v1/workspaces/alpha/handbook/x/move', () => Response.json({ page: handbookPage('x', null, { revision: 3 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()

    expect(screen.getByText('Its parent page is archived.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Move Page x up' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Move to the top' }))
    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/alpha/handbook/x/move').at(-1)?.body).toEqual({ parentId: null, beforeId: null }))
  })
})

describe('a page’s own screens', () => {
  it('starts a new child page with its parent chosen, and sends it on create', async () => {
    const api = handbookApi()
    api.on('POST', '/v1/workspaces/alpha/records', () => Response.json({ record: record('new-1') }, { status: 201 }))
    api.on('GET', '/v1/workspaces/alpha/records/new-1', () => Response.json({ record: record('new-1') }))
    api.on('GET', '/v1/workspaces/alpha/records/new-1/links', () => Response.json({ outgoing: [], incoming: [], truncated: false }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/new?parent=a')

    const picker = await screen.findByRole('combobox', { name: /Parent page/u })
    expect(screen.getByRole('option', { name: 'Draft (only editors and owners see it)' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Body' })).toHaveAttribute('aria-required', 'true')
    expect(picker).toHaveValue('a')
    expect(within(picker).getByRole('option', { name: '— Page a1' })).toBeInTheDocument()

    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Parental leave')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Owner' }), 'person-1')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Classification' }), 'internal')
    await user.type(screen.getByRole('textbox', { name: 'Body' }), 'Text')
    await user.selectOptions(picker, 'a1')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/alpha/records').at(-1)?.body).toMatchObject({ type: 'page', parentId: 'a1' }))
  })

  it('puts the parent picker between the title and the type’s layout on a new page (VEL-649)', async () => {
    handbookApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/new?parent=a')

    const picker = await screen.findByRole('combobox', { name: /Parent page/u })
    const title = screen.getByRole('textbox', { name: 'Title' })
    const status = screen.getByRole('combobox', { name: 'Status' })

    expect(title.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(picker.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('shows a breadcrumb of the pages above it, each a link', async () => {
    handbookApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/a1')

    const crumbs = await screen.findByRole('navigation', { name: 'Where this page sits' })
    expect(within(crumbs).getByRole('link', { name: 'Page a' })).toHaveAttribute('href', '/w/alpha/handbook/a')
  })
})

async function sidebarTree(): Promise<HTMLElement> {
  return screen.findByRole('list', { name: 'Handbook contents' })
}

describe('the handbook landing and the sidebar tree (VEL-715)', () => {
  it('opens the section on its first page', async () => {
    handbookApi()
    const { router } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    expect(await screen.findByRole('heading', { level: 1, name: 'Page a' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/handbook/a')
  })

  it('passes over a page whose parent is archived when it picks the first page', async () => {
    handbookApi('alpha', [handbookPage('x', null, { detached: true }), handbookPage('a', null)])
    const { router } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    await waitFor(() => expect(router.state.location.pathname).toBe('/w/alpha/handbook/a'))
  })

  it('says so when the handbook has no pages, and offers a new one', async () => {
    handbookApi('alpha', [])
    const { router } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).toBeInTheDocument()
    expect(await within(screen.getByRole('main')).findByText('No pages yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New page' })).toHaveAttribute('href', '/w/alpha/handbook/new')
    expect(router.state.location.pathname).toBe('/w/alpha/handbook')
  })

  it('marks the page on screen and opens the pages above it', async () => {
    handbookApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/a1')
    const tree = await sidebarTree()

    expect(within(tree).getByRole('link', { name: 'Page a1' })).toHaveAttribute('aria-current', 'page')
    expect(within(tree).getByRole('link', { name: 'Page a' })).not.toHaveAttribute('aria-current')
    expect(within(tree).getByRole('button', { name: 'Hide the pages under Page a' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(tree).getByRole('link', { name: /Page b/u })).toHaveTextContent('Draft')
  })

  it('shows and hides the pages under a page', async () => {
    handbookApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/a1')
    const tree = await sidebarTree()

    await user.click(within(tree).getByRole('button', { name: 'Hide the pages under Page a' }))

    expect(within(tree).queryByRole('link', { name: 'Page a1' })).toBeNull()
    await user.click(within(tree).getByRole('button', { name: 'Show the pages under Page a' }))
    expect(within(tree).getByRole('link', { name: 'Page a2' })).toHaveAttribute('href', '/w/alpha/handbook/a2')
  })

  it('gives an editor a new page link and the Arrange screen', async () => {
    handbookApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/a1')
    await sidebarTree()
    const sidebar = screen.getAllByRole('navigation', { name: 'Alpha sections' })[0]

    expect(within(sidebar!).getByRole('link', { name: 'New handbook page' })).toHaveAttribute('href', '/w/alpha/handbook/new')
    expect(within(sidebar!).getByRole('link', { name: 'Arrange pages' })).toHaveAttribute('href', '/w/alpha/handbook?view=arrange')
  })

  it('gives a viewer the full tree to read, and no new page link', async () => {
    handbookApi('beta')
    renderApp(fakeSessionSource({ session }), '/w/beta/handbook?view=arrange')
    await sidebarTree()
    const sidebar = screen.getAllByRole('navigation', { name: 'Beta sections' })[0]

    expect(within(sidebar!).getByRole('link', { name: 'All pages' })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar!).queryByRole('link', { name: /New/u })).toBeNull()
  })

  it('reads the tree again after a move on the Arrange screen', async () => {
    const api = handbookApi()
    api.on('POST', '/v1/workspaces/alpha/handbook/b/move', () => Response.json({ page: handbookPage('b', null, { revision: 3 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook?view=arrange')
    await treeList()
    const tree = await sidebarTree()
    expect(within(tree).getAllByRole('link').map((link) => link.textContent)).toEqual(['Page a', 'Page bDraft'])
    api.on('GET', '/v1/workspaces/alpha/handbook', () => Response.json({ pages: [handbookPage('b', null, { revision: 3 }), ...pages.slice(0, 3)], truncated: false }))

    await user.click(screen.getByRole('button', { name: 'Move Page b up' }))

    await waitFor(() => expect(within(tree).getAllByRole('link').map((link) => link.textContent)).toEqual(['Page b', 'Page a']))
  })
})

describe('where the page form puts its change notes and buttons (VEL-715)', () => {
  const twoColumns = (formActions: 'below' | 'column' | undefined) => ({
    sections: [{ columns: [['body', 'updated', 'attachments', 'history'], ['status', 'owner', 'tags', 'reviewBy', 'field:kind', 'classification', 'links']], widths: [2, 1] }],
    ...(formActions === undefined ? {} : { formActions }),
  })

  /** The layout column an element sits in. */
  function columnOf(element: HTMLElement): HTMLElement {
    const column = element.closest<HTMLElement>('.min-w-0.flex-col')
    if (column === null) {
      throw new Error('The element is not in a layout column.')
    }
    return column
  }

  it.each([
    ['in the last column when the layout says so', 'column' as const, true],
    ['under the layout when the layout says below', 'below' as const, false],
    ['under the layout when the layout says nothing', undefined, false],
  ])('puts them %s', async (_name, formActions, inColumn) => {
    const api = handbookApi()
    api.on('GET', '/v1/record-types/page', () => Response.json({ ...pageType, type: { ...pageType.type, layout: twoColumns(formActions) } }))
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook/new')

    const status = await screen.findByRole('combobox', { name: 'Status' })
    const column = columnOf(status)

    expect(within(column).queryByRole('button', { name: 'Save' }) !== null).toBe(inColumn)
    expect(within(column).queryByRole('textbox', { name: 'Summary' }) !== null).toBe(inColumn)
    expect(within(column).queryByRole('textbox', { name: 'Body' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })
})
