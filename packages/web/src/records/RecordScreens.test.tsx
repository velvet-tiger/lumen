import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ServedSections } from '../api/sectionsApi.ts'
import type { Session, SessionSource } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import type { FakeApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp as renderAppWithRail } from '../testing/renderApp.tsx'
import type { RenderedApp } from '../testing/renderApp.tsx'
import { withDefaultLayout } from '../testing/recordTypes.ts'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'
import { REMOVED_CONTENT_COMPARE_NOTE } from './historyLabels.ts'
import { formatCalendarDate } from './recordLabels.ts'

/**
 * The record screens with a type that exists only in this test. The
 * Projects section is pointed at it, so the screens can only be using what
 * the types API says: no code anywhere knows `test_widget`. People is an
 * ordinary records section, so each workspace lists its own Persons.
 */
const widgetRail: ServedSections = {
  ...testRail,
  sections: testRail.sections.map((section) =>
    section.slug === 'projects'
      ? { ...section, shows: { kind: 'records', recordType: 'test_widget' } }
      : section.slug === 'people'
        ? { ...section, shows: { kind: 'records', recordType: 'person' } }
        : section,
  ),
}

/** Renders the real routes with `widgetRail` as the served rail. */
function renderApp(source: SessionSource, path: string, state?: unknown): RenderedApp {
  return renderAppWithRail(source, path, state, fakeSectionsSource({ rail: widgetRail }))
}

const session: Session = {
  account: { name: 'Editor Person', email: 'editor@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

const widgetType = {
  type: {
    name: 'test_widget',
    statuses: ['open', 'closed'],
    reviewIntervalMonths: 3,
    reviewIntervalField: null,
    hasClassification: true,
    fixedClassification: null,
    ownerRequired: true,
    links: [{ kind: 'relates_to', targetType: 'test_widget', label: 'Relates to', inverseLabel: 'Related from' }],
    sortableDateFields: [],
    defaultSort: 'updated',
    listColumns: [],
    hiddenStatuses: [],
    editorOnlyStatuses: [],
    bodyRequired: false,
    acceptsAttachments: true,
    externalRefs: [],
    fieldsSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        colour: { type: 'string', enum: ['red', 'sea_green'], title: 'Colour' },
        code: { type: 'string', maxLength: 20 },
        notes: { type: 'string', maxLength: 500, title: 'Notes', 'x-lumen-multiline': true },
        due: { type: 'string', format: 'date', title: 'Due' },
        urgent: { type: 'boolean', title: 'Urgent' },
        aliases: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 100 }, title: 'Aliases' },
        links: {
          type: 'array',
          title: 'Links',
          items: {
            type: 'object',
            properties: { label: { type: 'string', title: 'Label' }, url: { type: 'string', format: 'uri', title: 'Address' } },
            required: ['label', 'url'],
            additionalProperties: false,
          },
        },
      },
      required: ['colour'],
      additionalProperties: false,
    },
  },
  classifications: ['none', 'internal', 'personal_information'],
}

const candidates = [{ id: 'person-1', title: 'Alex Example', workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha' } }]

function widget(overrides: Record<string, unknown> = {}) {
  return {
    id: 'w-1',
    workspaceId: 'ws-1',
    type: 'test_widget',
    title: 'First widget',
    slug: 'first-widget',
    status: 'open',
    ownerId: 'person-1',
    body:
      '# Heading\n\nSome **bold** text. <b>raw html</b> [site](https://example.com/x) [bad](javascript:alert(1)) ' +
      '[proto](//evil.example/a) [slash](/\\evil.example/b) [home](/w/alpha/projects) ![logo](https://example.com/logo.png) ' +
      '[![badge](https://example.com/badge.png)](https://example.com/ci)',
    fields: { colour: 'sea_green', links: [{ label: 'Docs', url: 'https://example.com/docs' }], urgent: true },
    classification: 'internal',
    reviewBy: '2027-01-15',
    revision: 3,
    archivedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    tags: [],
    ...overrides,
  }
}

/** A workspace's tags, as the tag route lists them: current first, then archived. */
function workspaceTag(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return { id, workspaceId: 'ws-1', name, archived: false, records: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', ...overrides }
}

const alphaTags = [workspaceTag('tag-garden', 'Gardening', { records: 2 }), workspaceTag('tag-cater', 'Catering'), workspaceTag('tag-old', 'Old area', { archived: true, records: 1 })]

function page(records: readonly unknown[], nextCursor: string | null = null) {
  return Response.json({ records, nextCursor })
}

const noLinks = { outgoing: [], incoming: [], truncated: false }

/** The size limit the attachment list reports in these tests: 25 MiB. */
const ATTACHMENT_LIMIT = 26_214_400

const noAttachments = { attachments: [], truncated: false, maxBytes: ATTACHMENT_LIMIT }

/** An attachment as the attachment routes describe it. */
function attachment(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    recordId: 'w-1',
    fileName: 'Contract.pdf',
    contentType: 'application/pdf',
    sizeBytes: 1536,
    sha256: 'a'.repeat(64),
    createdAt: '2026-11-20T00:00:00.000Z',
    uploader: { kind: 'account', accountId: 'account-1', name: 'Editor Person' },
    ...overrides,
  }
}

/** A revision as the history route lists it. */
function revisionSummary(revision: number, overrides: Record<string, unknown> = {}) {
  return {
    revision,
    createdAt: `2026-11-${String(10 + revision).padStart(2, '0')}T00:00:00.000Z`,
    actor: { kind: 'account', accountId: 'account-1', name: 'Editor Person', credential: null },
    surface: 'ui',
    summary: null,
    sources: [],
    revertedFrom: null,
    title: 'First widget',
    status: 'open',
    archived: false,
    redactedAt: null,
    ...overrides,
  }
}

/** One revision in full, as the history route reads it. */
function fullRevision(revision: number, overrides: Record<string, unknown> = {}) {
  return {
    ...revisionSummary(revision),
    slug: 'first-widget',
    owner: { id: 'person-1', name: 'Alex Example' },
    body: 'Line one\nLine two',
    fields: { colour: 'red' },
    classification: 'internal',
    reviewBy: '2027-01-15',
    tags: [],
    externalRefs: [],
    ...overrides,
  }
}

const noLinkChanges = { changes: [], nextCursor: null }

/** A suggestion from the search suggest route, as the record picker reads it. */
function suggestedWidget(id: string, title: string, workspace: { readonly id: string; readonly slug: string; readonly name: string }) {
  return { id, workspace, type: 'test_widget', title, status: 'open', archived: false }
}

const widgetHistory = { revisions: [revisionSummary(3), revisionSummary(2), revisionSummary(1)], nextCursor: null, hiddenCount: 0 }

function widgetApi(slug = 'alpha'): FakeApi {
  return stubApi({
    'GET /v1/record-types/test_widget': () => Response.json(withDefaultLayout(widgetType)),
    'GET /v1/record-types': () => Response.json({ types: [{ name: 'test_widget' }, { name: 'person' }] }),
    [`GET /v1/workspaces/${slug}/owner-candidates`]: () => Response.json({ candidates }),
    [`GET /v1/workspaces/${slug}/records`]: () => page([widget()]),
    [`GET /v1/workspaces/${slug}/records/w-1`]: () => Response.json({ record: widget() }),
    [`GET /v1/workspaces/${slug}/records/w-1/links`]: () => Response.json(noLinks),
    [`GET /v1/workspaces/${slug}/records/w-1/revisions`]: () => Response.json(widgetHistory),
    [`GET /v1/workspaces/${slug}/records/w-1/link-changes`]: () => Response.json(noLinkChanges),
    'GET /v1/search/suggest': () => Response.json({ suggestions: [] }),
    [`GET /v1/workspaces/${slug}/tags`]: () => Response.json({ tags: alphaTags }),
    [`GET /v1/workspaces/${slug}/records/w-1/attachments`]: () => Response.json(noAttachments),
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The query of the last list request, as parameters. */
/**
 * Answers record w-1's attachment list in alpha with `maxBytes`, and returns a wait that ends
 * once the editor has the limit. A paste before then is sent with no limit
 * known, so its too_large message cannot name it.
 */
function attachmentLimit(api: FakeApi, maxBytes: number = ATTACHMENT_LIMIT): () => Promise<void> {
  let answered: () => void = () => undefined
  const firstAnswer = new Promise<void>((resolve) => (answered = resolve))

  api.on('GET', '/v1/workspaces/alpha/records/w-1/attachments', () => {
    answered()
    return Response.json({ ...noAttachments, maxBytes })
  })

  // A macrotask after the answer, so the response is parsed and the state set inside act.
  return () => act(async () => firstAnswer.then(() => new Promise<void>((resolve) => setTimeout(resolve, 0))))
}

function lastListQuery(api: FakeApi, slug = 'alpha'): URLSearchParams {
  const requests = api.sent('GET', `/v1/workspaces/${slug}/records`)
  return new URLSearchParams(requests.at(-1)?.query ?? '')
}

/** The list keeps its filters closed. This opens them and returns the form. */
async function openListFilters(user: { click: (element: Element) => Promise<void> }): Promise<ReturnType<typeof within>> {
  const button = await screen.findByRole('button', { name: /^Filter/ })

  if (button.getAttribute('aria-expanded') !== 'true') {
    await user.click(button)
  }

  return within(screen.getByRole('form', { name: 'Filter and sort' }))
}

describe('the record list', () => {
  it('lists records of the section’s type, with status, owner and review date', async () => {
    const api = widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    const row = (await screen.findByRole('link', { name: 'First widget' })).closest('tr') as HTMLElement
    expect(within(row).getByText('Open')).toBeInTheDocument()
    expect(within(row).getByText('Alex Example')).toBeInTheDocument()
    expect(within(row).getByText(formatCalendarDate('2027-01-15'))).toBeInTheDocument()
    expect(lastListQuery(api).get('type')).toBe('test_widget')
    expect(screen.getByRole('link', { name: 'New' })).toHaveAttribute('href', '/w/alpha/projects/new')
  })

  it('filters by status, owner and typed fields, sorts, shows archived, and loads more', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records', (request) =>
      new URLSearchParams(request.query).get('cursor') === 'next-1'
        ? page([widget({ id: 'w-2', title: 'Second widget' })])
        : page([widget()], 'next-1'),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    expect(await screen.findByRole('button', { name: 'Filter' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('form', { name: 'Filter and sort' })).toBeNull()
    const filters = await openListFilters(user)

    await user.selectOptions(filters.getByRole('combobox', { name: 'Status' }), 'closed')
    await user.selectOptions(filters.getByRole('combobox', { name: 'Owner' }), 'person-1')
    await user.selectOptions(filters.getByRole('combobox', { name: 'Colour' }), 'sea_green')
    await user.selectOptions(filters.getByRole('combobox', { name: 'Urgent' }), 'true')
    await user.type(filters.getByRole('textbox', { name: 'Code is exactly' }), 'AB-1{Enter}')
    await user.selectOptions(filters.getByRole('combobox', { name: 'Sort' }), 'title')
    await user.click(filters.getByRole('checkbox', { name: 'Show archived' }))

    await waitFor(() => expect(lastListQuery(api).get('archived')).toBe('true'))
    const query = lastListQuery(api)
    expect(Object.fromEntries(query.entries())).toEqual({
      type: 'test_widget',
      sort: 'title',
      status: 'closed',
      owner: 'person-1',
      'field.colour': 'sea_green',
      'field.urgent': 'true',
      'field.code': 'AB-1',
      archived: 'true',
    })
    // Long text, dates and lists are not offered as filters.
    expect(filters.queryByRole('combobox', { name: /Notes|Due|Links/u })).toBeNull()

    await user.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('link', { name: 'Second widget' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'First widget' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('saves filters and sort as this browser’s default for the type, and resets them', async () => {
    const api = widgetApi()
    const first = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    const filters = await openListFilters(first.user)

    await first.user.selectOptions(filters.getByRole('combobox', { name: 'Status' }), 'closed')
    await first.user.selectOptions(filters.getByRole('combobox', { name: 'Sort' }), 'review_by')
    const code = filters.getByRole('textbox', { name: 'Code is exactly' })
    await first.user.type(code, 'AB-1{Enter}')
    await waitFor(() => expect(lastListQuery(api).get('field.code')).toBe('AB-1'))
    // The same input keeps focus after Enter applies the filter.
    expect(filters.getByRole('textbox', { name: 'Code is exactly' })).toBe(code)
    expect(code).toHaveFocus()
    await first.user.click(filters.getByRole('button', { name: 'Save as my default' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved as your default')
    first.unmount()

    const second = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    await screen.findByRole('link', { name: 'First widget' })
    await openListFilters(second.user)
    expect(lastListQuery(api).get('status')).toBe('closed')
    expect(lastListQuery(api).get('sort')).toBe('review_by')
    expect(lastListQuery(api).get('field.code')).toBe('AB-1')
    expect(screen.getByRole('textbox', { name: 'Code is exactly' })).toHaveValue('AB-1')

    await second.user.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(lastListQuery(api).get('status')).toBeNull())
    expect(lastListQuery(api).get('field.code')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Code is exactly' })).toHaveValue('')

    // Text typed but not yet applied is cleared by Reset too.
    await second.user.type(screen.getByRole('textbox', { name: 'Code is exactly' }), 'half typed')
    await second.user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByRole('textbox', { name: 'Code is exactly' })).toHaveValue('')
    expect(window.localStorage.getItem('lumen:record-list:test_widget')).toBeNull()
  })
})

describe('tags in the record list', () => {
  it('filters by one tag, archived ones included, and shows each record’s tags', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records', () => page([widget({ tags: [{ id: 'tag-garden', name: 'Gardening', archived: false }, { id: 'tag-old', name: 'Old area', archived: true }] })]))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    const row = (await screen.findByRole('link', { name: 'First widget' })).closest('tr') as HTMLElement
    expect(within(row).getByText('Gardening, Old area')).toBeInTheDocument()

    const filters = await openListFilters(user)
    const tagFilter = filters.getByRole('combobox', { name: 'Tag' })
    expect(within(tagFilter).getByRole('option', { name: 'Old area (archived)' })).toBeInTheDocument()
    await user.selectOptions(tagFilter, 'tag-old')

    await waitFor(() => expect(lastListQuery(api).get('tag')).toBe('tag-old'))

    await user.click(filters.getByRole('button', { name: 'Save as my default' }))
    expect(JSON.parse(window.localStorage.getItem('lumen:record-list:test_widget') ?? '{}')).toMatchObject({ tagId: 'tag-old' })
  })
})

describe('saved defaults the list can no longer use', () => {
  it('drops a status, owner, tag or field filter the type, the workspace or the person’s access no longer supports', async () => {
    window.localStorage.setItem(
      'lumen:record-list:test_widget',
      JSON.stringify({
        status: 'gone',
        ownerId: 'person-gone',
        // Deleted since, or another workspace's: defaults are per type, not per workspace.
        tagId: 'tag-gone',
        fields: { colour: 'blue', removed: 'x', code: 'AB-1', urgent: 'maybe' },
        sort: 'title',
        includeArchived: false,
      }),
    )
    const api = widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    await screen.findByRole('link', { name: 'First widget' })
    expect(Object.fromEntries(lastListQuery(api).entries())).toEqual({ type: 'test_widget', sort: 'title', 'field.code': 'AB-1' })
  })

  it('explains a refused list, and suggests Reset', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records', () => refusal(400, 'invalid_input'))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    expect(await screen.findByRole('alert')).toHaveTextContent('Lumen could not use part of that. Check the form and try again. If you saved a default for this list, Reset may help.')
  })
})

describe('a type with its own sorts and list columns', () => {
  const datedType = { ...widgetType, type: { ...widgetType.type, sortableDateFields: ['due'], defaultSort: 'field:due', listColumns: ['due', 'colour'] } }

  function datedApi(): FakeApi {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(datedType)))
    api.on('GET', '/v1/workspaces/alpha/records', () => page([widget({ fields: { colour: 'sea_green', due: '2027-07-01' } })]))
    return api
  }

  it('opens in the type’s default order and shows the type’s columns', async () => {
    const api = datedApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    const row = (await screen.findByRole('link', { name: 'First widget' })).closest('tr') as HTMLElement
    expect(lastListQuery(api).get('sort')).toBe('field:due')
    expect(screen.getByRole('columnheader', { name: 'Due' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Colour' })).toBeInTheDocument()
    expect(within(row).getByText(formatCalendarDate('2027-07-01'))).toBeInTheDocument()
    expect(within(row).getByText('Sea green')).toBeInTheDocument()

    const sort = (await openListFilters(user)).getByRole('combobox', { name: 'Sort' })
    expect(sort).toHaveValue('field:due')
    expect(within(sort).getByRole('option', { name: 'Due, soonest first' })).toBeInTheDocument()
  })

  it('replaces a saved sort the type no longer offers with its default, and resets to that default', async () => {
    window.localStorage.setItem(
      'lumen:record-list:test_widget',
      JSON.stringify({ status: null, ownerId: null, tagId: null, fields: {}, sort: 'field:gone', includeArchived: false }),
    )
    const api = datedApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    await screen.findByRole('link', { name: 'First widget' })
    expect(lastListQuery(api).get('sort')).toBe('field:due')

    await user.selectOptions((await openListFilters(user)).getByRole('combobox', { name: 'Sort' }), 'title')
    await waitFor(() => expect(lastListQuery(api).get('sort')).toBe('title'))
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(lastListQuery(api).get('sort')).toBe('field:due'))
  })
})

describe('a type that hides some statuses from its list', () => {
  const hidingType = { ...widgetType, type: { ...widgetType.type, hiddenStatuses: ['closed'] } }

  it('offers a toggle named for the hidden statuses, sends it, saves it, and lets a status filter show them anyway', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(hidingType)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    const filters = await openListFilters(user)

    await screen.findByRole('link', { name: 'First widget' })
    expect(lastListQuery(api).get('includeHidden')).toBeNull()

    const toggle = filters.getByRole('checkbox', { name: 'Show closed' })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await waitFor(() => expect(lastListQuery(api).get('includeHidden')).toBe('true'))

    await user.click(filters.getByRole('button', { name: 'Save as my default' }))
    expect(JSON.parse(window.localStorage.getItem('lumen:record-list:test_widget') ?? '{}')).toMatchObject({ includeHidden: true })

    await user.click(toggle)
    await user.selectOptions(filters.getByRole('combobox', { name: 'Status' }), 'closed')
    await waitFor(() => expect(lastListQuery(api).get('status')).toBe('closed'))
    expect(lastListQuery(api).get('includeHidden')).toBeNull()
  })

  it('disables the toggle, with a hint, while the status filter is a hidden status', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(hidingType)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    const filters = await openListFilters(user)
    const toggle = filters.getByRole('checkbox', { name: 'Show closed' })

    expect(toggle).toBeEnabled()
    await user.selectOptions(filters.getByRole('combobox', { name: 'Status' }), 'closed')
    await waitFor(() => expect(lastListQuery(api).get('status')).toBe('closed'))
    expect(toggle).toBeDisabled()
    expect(toggle).toHaveAccessibleDescription('The status filter shows these already.')

    await user.selectOptions(filters.getByRole('combobox', { name: 'Status' }), 'open')
    expect(toggle).toBeEnabled()
  })

  it('says on an empty list which statuses are hidden and how to show them', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(hidingType)))
    api.on('GET', '/v1/workspaces/alpha/records', () => page([]))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    expect(await screen.findByText(/No records match\./u)).toHaveTextContent('No records match. Closed records are hidden. Tick Show closed to see them.')

    await user.click((await openListFilters(user)).getByRole('checkbox', { name: 'Show closed' }))
    await waitFor(() => expect(screen.getByText(/No records match\./u)).toHaveTextContent(/^No records match\.$/u))
  })

  it('shows no toggle for a type that hides nothing, and reads an old saved default as not showing them', async () => {
    window.localStorage.setItem(
      'lumen:record-list:test_widget',
      JSON.stringify({ status: null, ownerId: null, tagId: null, fields: {}, sort: 'title', includeArchived: false }),
    )
    const api = widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    await screen.findByRole('link', { name: 'First widget' })
    expect(lastListQuery(api).get('sort')).toBe('title')
    expect(screen.queryByRole('checkbox', { name: /^Show (?!archived)/u })).toBeNull()
  })
})

describe('focus when a record opens', () => {
  it('moves focus from the list to the record heading, and keeps it when the record arrives', async () => {
    widgetApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    await user.click(await screen.findByRole('link', { name: 'First widget' }))

    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'First widget' })).toHaveFocus())
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
    expect(screen.getByRole('heading', { level: 1, name: 'First widget' })).toHaveFocus()
  })
})

describe('the record detail', () => {
  it('shows the body as markdown, without raw HTML or unsafe links, the fields, the links and the history', async () => {
    widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    expect(await screen.findByRole('heading', { level: 1, name: 'First widget' })).toBeInTheDocument()
    const body = within(screen.getByRole('region', { name: 'Body' }))
    expect(body.getByRole('heading', { level: 1, name: 'Heading' })).toBeInTheDocument()
    expect(body.getByText('bold').tagName).toBe('STRONG')
    expect(body.queryByText('raw html')).toBeNull()
    expect(document.querySelector('.markdown b')).toBeNull()
    const external = body.getByRole('link', { name: 'site' })
    expect(external).toHaveAttribute('href', 'https://example.com/x')
    expect(external).toHaveAttribute('target', '_blank')
    expect(external).toHaveAttribute('rel', 'noopener noreferrer')
    expect(body.getByText('bad').closest('a')?.getAttribute('href') ?? '').not.toMatch(/javascript/iu)
    // A protocol-relative address reaches another site, so it opens as an external link.
    expect(body.getByRole('link', { name: 'proto' })).toHaveAttribute('target', '_blank')
    expect(body.getByRole('link', { name: 'proto' })).toHaveAttribute('rel', 'noopener noreferrer')
    // react-markdown encodes a backslash, so `/\host` stays a path on Lumen.
    expect(body.getByRole('link', { name: 'slash' })).toHaveAttribute('href', '/%5Cevil.example/b')
    expect(body.getByRole('link', { name: 'home' })).not.toHaveAttribute('target')
    // Images are never loaded, and show as plain text: inside a link, a link of its own would nest.
    expect(document.querySelector('.markdown img')).toBeNull()
    expect(body.getByText('Image: logo (https://example.com/logo.png)').closest('a')).toBeNull()
    const linked = body.getByRole('link', { name: 'Image: badge (https://example.com/badge.png)' })
    expect(linked).toHaveAttribute('href', 'https://example.com/ci')
    expect(linked.querySelector('a')).toBeNull()

    const fields = within(screen.getByRole('region', { name: 'Fields' }))
    expect(fields.getByText('Sea green')).toBeInTheDocument()
    expect(fields.getByText('Internal')).toBeInTheDocument()
    expect(fields.getByText('Alex Example')).toBeInTheDocument()
    expect(fields.getByText('Yes')).toBeInTheDocument()
    expect(fields.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', 'https://example.com/docs')

    expect(fields.getByText('Tags').nextElementSibling).toHaveTextContent('None')

    expect(await within(screen.getByRole('region', { name: 'Links' })).findByText('No links yet.')).toBeInTheDocument()
    expect(await within(screen.getByRole('region', { name: 'History' })).findByRole('listitem', { name: 'Revision 3' })).toBeInTheDocument()
  })

  it('shows the record’s tags, marking an archived one', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () =>
      Response.json({ record: widget({ tags: [{ id: 'tag-garden', name: 'Gardening', archived: false }, { id: 'tag-old', name: 'Old area', archived: true }] }) }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const chips = within(await screen.findByRole('list', { name: 'Tags' }))
    expect(chips.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Gardening', 'Old area (archived)'])
  })

  it('archives after confirming, then restores, each naming the revision it saw', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records/w-1/archive', () => {
      const archived = widget({ revision: 4, archivedAt: '2026-11-21T00:00:00.000Z' })
      api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: archived }))
      return Response.json({ record: archived })
    })
    api.on('POST', '/v1/workspaces/alpha/records/w-1/restore', () => {
      const restored = widget({ revision: 5 })
      api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: restored }))
      return Response.json({ record: restored })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    await user.click(await screen.findByRole('button', { name: 'Archive' }))
    const dialog = await screen.findByRole('dialog', { name: 'Archive First widget?' })
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/archive')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }))

    expect(await screen.findByText('Archived First widget.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/archive').map((request) => request.headers['if-match'])).toEqual(['"3"'])
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()

    await user.click(await screen.findByRole('button', { name: 'Restore' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Restore First widget?' })).getByRole('button', { name: 'Restore' }))

    expect(await screen.findByText('Restored First widget.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/restore').map((request) => request.headers['if-match'])).toEqual(['"4"'])
    expect(await screen.findByRole('link', { name: 'Edit' })).toBeInTheDocument()
  })
})

describe('creating and editing', () => {
  it('creates a record from a form built from the type, with a markdown preview', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () => {
      api.on('GET', '/v1/workspaces/alpha/records/w-new', () => Response.json({ record: widget({ id: 'w-new', title: 'Made here', revision: 1 }) }))
      return Response.json({ record: widget({ id: 'w-new', title: 'Made here', revision: 1 }) }, { status: 201 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Made here')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'closed')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Owner' }), 'person-1')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Classification' }), 'personal_information')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Colour' }), 'red')
    await user.type(screen.getByRole('textbox', { name: 'Notes (optional)' }), 'Line one')
    await user.click(screen.getByRole('checkbox', { name: 'Urgent (optional)' }))
    // Only current tags are offered on a new record.
    const tagPicker = within(screen.getByRole('group', { name: 'Tags (optional)' }))
    await user.click(tagPicker.getByRole('combobox', { name: 'Tags' }))
    expect(tagPicker.queryByRole('option', { name: /Old area/u })).toBeNull()
    await user.click(tagPicker.getByRole('option', { name: 'Gardening' }))
    await user.click(screen.getByRole('button', { name: 'Add to aliases' }))
    await user.type(screen.getByRole('textbox', { name: 'Aliases 1' }), 'Gadget')
    await user.click(screen.getByRole('button', { name: 'Add to links' }))
    await user.type(screen.getByRole('textbox', { name: 'Label 1' }), 'Repo')
    await user.type(screen.getByRole('textbox', { name: 'Address 1' }), 'https://example.com/repo')
    await user.type(screen.getByRole('textbox', { name: 'Body' }), '## Plan')
    await user.click(screen.getByRole('tab', { name: 'Preview' }))
    expect(within(screen.getByRole('tabpanel', { name: 'Preview' })).getByRole('heading', { level: 2, name: 'Plan' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Made here' })).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/records').map((request) => request.body)).toEqual([
      {
        type: 'test_widget',
        title: 'Made here',
        status: 'closed',
        ownerId: 'person-1',
        classification: 'personal_information',
        body: '## Plan',
        // Empty optional fields are left out; the review date too, so the type's interval sets it.
        fields: { colour: 'red', notes: 'Line one', urgent: true, aliases: ['Gadget'], links: [{ label: 'Repo', url: 'https://example.com/repo' }] },
        tagIds: ['tag-garden'],
      },
    ])
  })

  it('shows the server’s problems with a field next to it', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () =>
      Response.json({ error: 'invalid_fields', issues: [{ path: 'fields.links.0.url', message: 'Use a web address' }] }, { status: 422 }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Bad link')
    await user.click(screen.getByRole('button', { name: 'Add to links' }))
    await user.type(screen.getByRole('textbox', { name: 'Label 1' }), 'Repo')
    await user.type(screen.getByRole('textbox', { name: 'Address 1' }), 'ftp://x')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Some fields need fixing.')
    expect(screen.getByRole('textbox', { name: 'Address 1' })).toHaveAccessibleDescription('Use a web address')
  })

  it('puts a row’s problem under the right row when an empty row before it was left out', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () =>
      Response.json({ error: 'invalid_fields', issues: [{ path: 'fields.links.0.url', message: 'Use a web address' }] }, { status: 422 }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Two rows')
    await user.click(screen.getByRole('button', { name: 'Add to links' }))
    await user.click(screen.getByRole('button', { name: 'Add to links' }))
    await user.type(screen.getByRole('textbox', { name: 'Label 2' }), 'Repo')
    await user.type(screen.getByRole('textbox', { name: 'Address 2' }), 'ftp://x')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByRole('alert')
    // Only the second row was sent, as row 0.
    expect(api.sent('POST', '/v1/workspaces/alpha/records')[0]?.body).toMatchObject({ fields: { links: [{ label: 'Repo', url: 'ftp://x' }] } })
    expect(screen.getByRole('textbox', { name: 'Address 2' })).toHaveAccessibleDescription('Use a web address')
    expect(screen.getByRole('textbox', { name: 'Address 1' })).not.toHaveAccessibleDescription()
  })

  it('shows problems with the title and body under them, and others in the notice', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () =>
      Response.json(
        {
          error: 'invalid_input',
          issues: [
            { path: 'title', message: 'Too long for a title' },
            { path: 'body', message: 'Body has a NUL' },
            { path: 'fields', message: 'The fields take more than 262144 bytes as JSON' },
          ],
        },
        { status: 400 },
      ),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Anything')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The fields take more than 262144 bytes as JSON')
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveAccessibleDescription('Too long for a title')
    expect(screen.getByRole('textbox', { name: 'Body' })).toHaveAccessibleDescription('Body has a NUL')
  })

  it('puts in the notice any field problem no input shows: a whole row, or a field with no input', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () =>
      Response.json(
        {
          error: 'invalid_fields',
          issues: [
            { path: 'fields.links.0', message: 'Row is not an object' },
            { path: 'fields.mystery', message: 'Unrecognised key' },
          ],
        },
        { status: 422 },
      ),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Odd')
    await user.click(screen.getByRole('button', { name: 'Add to links' }))
    await user.type(screen.getByRole('textbox', { name: 'Label 1' }), 'Repo')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('links.0: Row is not an object')
    expect(alert).toHaveTextContent('mystery: Unrecognised key')
  })

  it('edits a record, naming the revision it started from', async () => {
    const api = widgetApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ title: 'Renamed', revision: 4 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const title = await screen.findByRole('textbox', { name: 'Title' })
    expect(title).toHaveValue('First widget')
    expect(screen.getByRole('combobox', { name: 'Colour' })).toHaveValue('sea_green')
    expect(screen.getByRole('textbox', { name: 'Address 1' })).toHaveValue('https://example.com/docs')
    await user.clear(title)
    await user.type(title, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Remove links 1' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    const [sent] = api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')
    expect(sent?.headers['if-match']).toBe('"3"')
    expect(sent?.body).toEqual({
      title: 'Renamed',
      status: 'open',
      ownerId: 'person-1',
      reviewBy: '2027-01-15',
      classification: 'internal',
      body: widget().body,
      fields: { colour: 'sea_green', urgent: true },
    })
  })

  it('keeps an archived tag the record has until it is unticked, and sends tags only when they change', async () => {
    const api = widgetApi()
    const tagged = widget({ tags: [{ id: 'tag-old', name: 'Old area', archived: true }] })
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: tagged }))
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 4 }) }))
    const { user, unmount } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const picker = within(await screen.findByRole('group', { name: 'Tags (optional)' }))
    expect(picker.getByRole('button', { name: 'Remove Old area' })).toBeInTheDocument()
    await user.click(picker.getByRole('combobox', { name: 'Tags' }))
    expect(picker.getByRole('option', { name: 'Gardening' })).toBeInTheDocument()

    // A save that leaves the tags alone does not send them.
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' again')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).not.toHaveProperty('tagIds')
    unmount()

    const second = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')
    const again = within(await screen.findByRole('group', { name: 'Tags (optional)' }))
    await second.user.click(again.getByRole('button', { name: 'Remove Old area' }))
    await second.user.click(again.getByRole('combobox', { name: 'Tags' }))
    await second.user.click(again.getByRole('option', { name: 'Catering' }))
    await second.user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(2))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[1]?.body).toMatchObject({ tagIds: ['tag-cater'] })
  })

  it('shows a refused tag as a readable message', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () => refusal(422, 'tag_invalid'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Tagged')
    const tags = within(screen.getByRole('group', { name: 'Tags (optional)' }))
    await user.click(tags.getByRole('combobox', { name: 'Tags' }))
    await user.click(tags.getByRole('option', { name: 'Catering' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('One of the tags is not in this workspace’s list, or is archived.')
  })

  it('adds a tag the workspace does not have yet, then sends it with the record', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/tags', () => Response.json({ tag: workspaceTag('tag-new', 'Facilities') }, { status: 201 }))
    api.on('POST', '/v1/workspaces/alpha/records', () => {
      api.on('GET', '/v1/workspaces/alpha/records/w-new', () => Response.json({ record: widget({ id: 'w-new', title: 'Tagged', revision: 1 }) }))
      return Response.json({ record: widget({ id: 'w-new', title: 'Tagged', revision: 1 }) }, { status: 201 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Tagged')
    const tags = within(screen.getByRole('group', { name: 'Tags (optional)' }))
    await user.type(tags.getByRole('combobox', { name: 'Tags' }), 'fac')
    expect(tags.getByRole('option', { name: 'Add fac' })).toBeInTheDocument()
    expect(tags.queryByRole('option', { name: 'Gardening' })).toBeNull()
    await user.clear(tags.getByRole('combobox', { name: 'Tags' }))
    await user.type(tags.getByRole('combobox', { name: 'Tags' }), 'Facilities')
    await user.click(tags.getByRole('option', { name: 'Add Facilities' }))

    expect(tags.getByRole('button', { name: 'Remove Facilities' })).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/tags').map((request) => request.body)).toEqual([{ name: 'Facilities' }])

    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Tagged' })).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/records')[0]?.body).toMatchObject({ title: 'Tagged', tagIds: ['tag-new'] })
  })

  it('never overwrites a newer save: it shows the newer version, and loads it on request keeping everything the person typed', async () => {
    const api = widgetApi()
    const newer = widget({ title: 'Changed elsewhere', body: 'Their **new** body', revision: 4, updatedAt: '2026-11-22T03:00:00.000Z' })
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ error: 'stale', record: newer }, { status: 409 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.type(title, 'My better title')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Colour' }), 'red')
    const body = screen.getByRole('textbox', { name: 'Body' })
    await user.clear(body)
    await user.type(body, 'My careful words')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    const dialogElement = await screen.findByRole('dialog', { name: 'Someone else saved this record first' })
    const dialog = within(dialogElement)
    expect(dialogElement).toHaveAccessibleDescription(/To save, load the newer version\. Your unsaved changes will stay on screen to copy back in\./u)
    expect(dialog.getByText('Changed elsewhere')).toBeInTheDocument()
    expect(dialog.getByText('new').tagName).toBe('STRONG')
    expect(dialog.getByText(/revision 4/u)).toBeInTheDocument()
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1)

    // Closing leaves the form as it was, and saves nothing. The footer's Close and the corner's do the same.
    const closes = dialog.getAllByRole('button', { name: 'Close' })
    expect(closes).toHaveLength(2)
    await user.click(closes[1] as HTMLElement)
    expect(screen.getByRole('textbox', { name: 'Body' })).toHaveValue('My careful words')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Load the newer version' }))

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Changed elsewhere')
    expect(screen.getByRole('textbox', { name: 'Body' })).toHaveValue('Their **new** body')
    const kept = within(screen.getByRole('region', { name: 'Your unsaved changes' }))
    expect(kept.getByRole('textbox', { name: 'Your unsaved text, to copy back in' })).toHaveValue('My careful words')
    expect(kept.getByText('Title').nextElementSibling).toHaveTextContent('My better title')
    expect(kept.getByText('Colour').nextElementSibling).toHaveTextContent('red')
    // Values they did not change are not listed.
    expect(kept.queryByText('Status')).toBeNull()

    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 5 }) }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(3))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1').map((request) => request.headers['if-match'])).toEqual(['"3"', '"3"', '"4"'])
  })

  it('refuses to save a form with a field it cannot show, and says which', async () => {
    const api = widgetApi()
    const odd = structuredClone(widgetType)
    Object.assign(odd.type.fieldsSchema.properties, { settings: { type: 'object', title: 'Settings' } })
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(odd)))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    expect(await screen.findByRole('alert')).toHaveTextContent('Lumen cannot show the field “Settings”')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('tells a new record its review interval from the type’s own field when it is set (VEL-567)', async () => {
    const api = widgetApi()
    const every = structuredClone(widgetType)
    Object.assign(every.type, { reviewIntervalField: 'reviewEvery' })
    Object.assign(every.type.fieldsSchema.properties, { reviewEvery: { type: 'integer', minimum: 1, maximum: 60, title: 'Review every' } })
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(every)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    expect(await screen.findByText('Leave empty to review in 3 months.')).toBeInTheDocument()

    await user.type(screen.getByRole('spinbutton', { name: /Review every/u }), '6')
    expect(screen.getByText('Leave empty to review in 6 months.')).toBeInTheDocument()

    await user.clear(screen.getByRole('spinbutton', { name: /Review every/u }))
    expect(screen.getByText('Leave empty to review in 3 months.')).toBeInTheDocument()
  })

  it('shows a refusal as a readable message', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records', () => refusal(403, 'forbidden'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Nope')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Only an editor or owner of this workspace can change records.')
  })
})

describe('the history', () => {
  it('shows each revision with its time, who made it, where from, the summary and the sources, and loads more', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions', (request) =>
      new URLSearchParams(request.query).get('cursor') === '2'
        ? Response.json({ revisions: [revisionSummary(1, { actor: { kind: 'system', accountId: null, name: null, credential: null }, surface: 'migration' })], nextCursor: null, hiddenCount: 0 })
        : Response.json({
            revisions: [
              revisionSummary(3, { revertedFrom: 1, summary: 'Back to the first colour' }),
              revisionSummary(2, { surface: 'mcp', summary: 'Adds the docs link', sources: ['https://example.com/ticket', 'javascript:alert(1)', 'docs/plans/plan.md'] }),
            ],
            nextCursor: '2',
            hiddenCount: 0,
          }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    const third = within(await history.findByRole('listitem', { name: 'Revision 3' }))
    expect(third.getByText('Revision 3 (current)')).toBeInTheDocument()
    expect(third.getByText('Reverted to revision 1.')).toBeInTheDocument()
    expect(third.getByText('Back to the first colour')).toBeInTheDocument()
    expect(third.getByText('Editor Person')).toBeInTheDocument()

    const second = within(history.getByRole('listitem', { name: 'Revision 2' }))
    expect(second.getByText('via MCP')).toBeInTheDocument()
    const sources = within(second.getByRole('list', { name: 'Sources' }))
    expect(sources.getByRole('link', { name: 'https://example.com/ticket' })).toHaveAttribute('target', '_blank')
    expect(sources.getByRole('link', { name: 'https://example.com/ticket' })).toHaveAttribute('rel', 'noopener noreferrer')
    // Only a web address is a link. Anything else, however it starts, is text.
    expect(sources.getByText('javascript:alert(1)').closest('a')).toBeNull()
    expect(sources.getByText('docs/plans/plan.md').closest('a')).toBeNull()

    await user.click(history.getByRole('button', { name: 'Load more' }))
    const first = within(await history.findByRole('listitem', { name: 'Revision 1' }))
    expect(first.getByText('Lumen')).toBeInTheDocument()
    expect(first.getByText('via Migration')).toBeInTheDocument()
    expect(history.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('names the API key a revision was made through, or says the key was deleted (VEL-545)', async () => {
    const api = widgetApi()
    const viaKey = (name: string | null, deleted: boolean) => ({ kind: 'api_key', accountId: 'account-1', name: 'Editor Person', credential: { kind: 'api_key', name, deleted } })
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions', () =>
      Response.json({
        revisions: [
          revisionSummary(3, { actor: viaKey('Laptop agent', false), surface: 'mcp', summary: 'Adds the renewal date', sources: ['VEL-545'] }),
          revisionSummary(2, { actor: viaKey(null, true), surface: 'mcp' }),
          revisionSummary(1),
        ],
        nextCursor: null,
        hiddenCount: 0,
      }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    const third = within(await history.findByRole('listitem', { name: 'Revision 3' }))
    expect(third.getByText('Editor Person, via key Laptop agent')).toBeInTheDocument()
    expect(third.getByText('via MCP')).toBeInTheDocument()
    expect(third.getByText('Adds the renewal date')).toBeInTheDocument()
    expect(within(third.getByRole('list', { name: 'Sources' })).getByText('VEL-545')).toBeInTheDocument()
    expect(within(history.getByRole('listitem', { name: 'Revision 2' })).getByText('Editor Person, via a deleted key')).toBeInTheDocument()
    expect(within(history.getByRole('listitem', { name: 'Revision 1' })).getByText('Editor Person')).toBeInTheDocument()
  })

  it('compares two revisions: each changed value side by side, and the body line by line', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/1', () => Response.json({ revision: fullRevision(1) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/3', () =>
      Response.json({ revision: fullRevision(3, { title: 'Renamed widget', body: 'Line one\nLine 2', fields: { colour: 'sea_green', retired: 'x' }, tags: [{ id: 'tag-garden', name: 'Gardening' }] }) }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 3' })).getByRole('checkbox', { name: 'Compare' }))
    await user.click(within(history.getByRole('listitem', { name: 'Revision 1' })).getByRole('checkbox', { name: 'Compare' }))

    const compare = within(await screen.findByRole('region', { name: 'Changes from revision 1 to revision 3' }))
    const titleRow = (await compare.findByRole('rowheader', { name: 'Title' })).closest('tr') as HTMLElement
    expect(within(titleRow).getByText('First widget')).toBeInTheDocument()
    expect(within(titleRow).getByText('Renamed widget')).toBeInTheDocument()
    const colourRow = compare.getByRole('rowheader', { name: 'Colour' }).closest('tr') as HTMLElement
    expect(within(colourRow).getByText('Red')).toBeInTheDocument()
    expect(within(colourRow).getByText('Sea green')).toBeInTheDocument()
    expect(compare.getByRole('rowheader', { name: 'Tags' })).toBeInTheDocument()
    // A field the type no longer has still shows, by name.
    expect(compare.getByRole('rowheader', { name: 'Retired' })).toBeInTheDocument()
    // Values that did not change are not listed.
    expect(compare.queryByRole('rowheader', { name: 'Status' })).toBeNull()

    const body = compare.getByLabelText('Body changes')
    expect(body.querySelector('del')).toHaveTextContent('Line two')
    expect(body.querySelector('ins')).toHaveTextContent('Line 2')
  })

  it('lists the external references when they differ between the two revisions', async () => {
    const api = widgetApi()
    const acme = { provider: 'kelpie', objectType: 'company', externalId: 'com_1', displayName: 'Acme Hosting' }
    const renewal = { provider: 'kelpie', objectType: 'deal', externalId: 'del_1', displayName: 'Renewal' }
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/1', () => Response.json({ revision: fullRevision(1, { externalRefs: [acme] }) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/3', () => Response.json({ revision: fullRevision(3, { externalRefs: [acme, renewal] }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 3' })).getByRole('checkbox', { name: 'Compare' }))
    await user.click(within(history.getByRole('listitem', { name: 'Revision 1' })).getByRole('checkbox', { name: 'Compare' }))

    const compare = within(await screen.findByRole('region', { name: 'Changes from revision 1 to revision 3' }))
    const row = (await compare.findByRole('rowheader', { name: 'External references' })).closest('tr') as HTMLElement
    expect(within(row).getByText('Acme Hosting')).toBeInTheDocument()
    expect(within(row).getByText('Acme Hosting, Renewal')).toBeInTheDocument()
    expect(compare.queryByText('These revisions have the same content.')).toBeNull()
  })

  it('says when a platform admin removed a revision’s content, with no name, and offers no revert to it', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions', () =>
      Response.json({
        revisions: [revisionSummary(3), revisionSummary(2), revisionSummary(1, { redactedAt: '2026-12-05T10:00:00.000Z' })],
        nextCursor: null,
        hiddenCount: 0,
      }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    const removed = within(await history.findByRole('listitem', { name: 'Revision 1' }))
    expect(removed.getByText(/^Content removed on .+ by a platform admin\.$/u)).toBeInTheDocument()
    expect(removed.queryByRole('button', { name: 'Revert to this revision' })).toBeNull()
    expect(within(history.getByRole('listitem', { name: 'Revision 2' })).getByRole('button', { name: 'Revert to this revision' })).toBeInTheDocument()
  })

  it('notes in a comparison that one of the revisions had its content removed', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/1', () =>
      Response.json({
        revision: fullRevision(1, { redactedAt: '2026-12-05T10:00:00.000Z', title: 'Removed', body: '', summary: null, sources: [], fields: {}, tags: [] }),
      }),
    )
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/3', () => Response.json({ revision: fullRevision(3) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 1' })).getByRole('checkbox', { name: 'Compare' }))
    await user.click(within(history.getByRole('listitem', { name: 'Revision 3' })).getByRole('checkbox', { name: 'Compare' }))

    expect(await history.findByText(REMOVED_CONTENT_COMPARE_NOTE)).toBeInTheDocument()
  })

  it('reverts after confirming, sending the current revision, and reloads the record', async () => {
    const api = widgetApi()
    let current = widget()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: current }))
    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () => {
      current = widget({ revision: 4, title: 'Old title' })
      return Response.json({ record: current })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    // The current revision has nothing to revert to.
    expect(within(await history.findByRole('listitem', { name: 'Revision 3' })).queryByRole('button', { name: 'Revert to this revision' })).toBeNull()
    await user.click(within(history.getByRole('listitem', { name: 'Revision 1' })).getByRole('button', { name: 'Revert to this revision' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Revert to revision 1?' }))
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/revert')).toHaveLength(0)
    await user.click(dialog.getByRole('button', { name: 'Revert' }))

    expect(await screen.findByText('Reverted to revision 1. This is now revision 4.')).toBeInTheDocument()
    const sent = api.sent('POST', '/v1/workspaces/alpha/records/w-1/revert')
    expect(sent.map((request) => [request.headers['if-match'], request.body])).toEqual([['"3"', { toRevision: 1 }]])
    expect(await screen.findByRole('heading', { level: 1, name: 'Old title' })).toBeInTheDocument()
  })

  it('reloads the record when a revert finds it stale, and shows a refusal in words', async () => {
    const api = widgetApi()
    let current = widget()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: current }))
    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () => {
      current = widget({ revision: 5, title: 'Saved elsewhere' })
      return Response.json({ error: 'stale', record: current }, { status: 409 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 2' })).getByRole('button', { name: 'Revert to this revision' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Revert to revision 2?' })).getByRole('button', { name: 'Revert' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else saved this record first.')
    expect(await screen.findByRole('heading', { level: 1, name: 'Saved elsewhere' })).toBeInTheDocument()

    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () => refusal(422, 'tag_invalid'))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 1' })).getByRole('button', { name: 'Revert to this revision' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Revert to revision 1?' })).getByRole('button', { name: 'Revert' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('One of the tags is not in this workspace’s list, or is archived.')
  })

  it('says why a revert was refused in the History panel’s own words, with what the server found', async () => {
    const api = widgetApi()
    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () =>
      Response.json(
        {
          error: 'invalid_input',
          issues: [
            { path: 'toRevision', message: 'Revision 1 no longer fits this kind of record' },
            { path: 'fields.colour', message: 'Choose one of the colours offered' },
          ],
        },
        { status: 400 },
      ),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 1' })).getByRole('button', { name: 'Revert to this revision' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Revert to revision 1?' })).getByRole('button', { name: 'Revert' }))

    const alert = await screen.findByRole('alert')
    // Each thing once, with the field named, and no internal code.
    expect(alert).toHaveTextContent(
      'That revision no longer fits this kind of record, so it cannot be restored. Edit the record instead. colour: Choose one of the colours offered.',
    )
    expect(alert.textContent?.match(/Edit the record instead/gu)).toHaveLength(1)
    expect(alert).not.toHaveTextContent('invalid_fields')
    expect(alert).not.toHaveTextContent('Check the form')

    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () => refusal(409, 'slug_taken'))
    await user.click(within(history.getByRole('listitem', { name: 'Revision 2' })).getByRole('button', { name: 'Revert to this revision' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Revert to revision 2?' })).getByRole('button', { name: 'Revert' }))
    expect(await screen.findByText(/now has that revision’s short name/u)).toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toHaveTextContent('Change the title')

    api.on('POST', '/v1/workspaces/alpha/records/w-1/revert', () =>
      Response.json({ error: 'no_change', issues: [{ path: 'toRevision', message: 'The record is at revision 2 now' }] }, { status: 409 }),
    )
    await user.click(within(history.getByRole('listitem', { name: 'Revision 2' })).getByRole('button', { name: 'Revert to this revision' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Revert to revision 2?' })).getByRole('button', { name: 'Revert' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The record is at that revision now, so there is nothing to revert.'))
    expect(screen.getByRole('alert')).not.toHaveTextContent('The record is at revision 2 now')
  })

  it('says a body changed too much to show line by line, rather than freezing', async () => {
    const api = widgetApi()
    const lines = (prefix: string) => Array.from({ length: 2_000 }, (_, index) => `${prefix} ${index}`).join('\n')
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/1', () => Response.json({ revision: fullRevision(1, { body: lines('old') }) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions/2', () => Response.json({ revision: fullRevision(2, { body: lines('new') }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    await user.click(within(await history.findByRole('listitem', { name: 'Revision 2' })).getByRole('checkbox', { name: 'Compare' }))
    await user.click(within(history.getByRole('listitem', { name: 'Revision 1' })).getByRole('checkbox', { name: 'Compare' }))

    const compare = within(await screen.findByRole('region', { name: 'Changes from revision 1 to revision 2' }))
    expect(await compare.findByText(/The body changed too much to show line by line/u)).toBeInTheDocument()
    expect(compare.queryByLabelText('Body changes')).toBeNull()
  })

  it('offers no revert on an archived record', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ archivedAt: '2026-11-25T00:00:00.000Z' }) }))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const history = within(await screen.findByRole('region', { name: 'History' }))
    expect(await history.findByRole('listitem', { name: 'Revision 1' })).toBeInTheDocument()
    expect(history.queryByRole('button', { name: 'Revert to this revision' })).toBeNull()
  })

  it('sends a summary and sources with a save, one source per line', async () => {
    const api = widgetApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 4 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const notes = within(await screen.findByRole('group', { name: 'About this change (optional)' }))
    await user.type(notes.getByRole('textbox', { name: 'Summary' }), 'Fixes the colour')
    await user.type(notes.getByRole('textbox', { name: 'Sources' }), 'https://example.com/a{Enter}{Enter}  VEL-527  ')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).toMatchObject({ summary: 'Fixes the colour', sources: ['https://example.com/a', 'VEL-527'] })
  })

  it('sends no summary or sources when they are left empty', async () => {
    const api = widgetApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 4 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), ' again')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).not.toHaveProperty('summary')
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).not.toHaveProperty('sources')
  })

  it('names who saved the newer version in the conflict notice', async () => {
    const api = widgetApi()
    const newer = widget({ title: 'Changed elsewhere', revision: 4 })
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ error: 'stale', record: newer }, { status: 409 }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/revisions', () =>
      Response.json({ revisions: [revisionSummary(4, { actor: { kind: 'account', accountId: 'account-2', name: 'Robin Other', credential: null }, surface: 'api' })], nextCursor: '4', hiddenCount: 0 }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), ' again')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    const dialog = within(await screen.findByRole('dialog', { name: 'Someone else saved this record first' }))
    expect(await dialog.findByText('Saved by Robin Other via API.')).toBeInTheDocument()
    expect(new URLSearchParams(api.sent('GET', '/v1/workspaces/alpha/records/w-1/revisions').at(-1)?.query ?? '').get('limit')).toBe('1')
  })
})

describe('link changes in the history (VEL-581)', () => {
  /** The list's own items, not the items of the source lists inside them. */
  function changeItems(list: HTMLElement): readonly HTMLElement[] {
    return [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.tagName === 'LI')
  }

  const alpha = { id: 'ws-1', slug: 'alpha', name: 'Alpha' }
  const beta = { id: 'ws-2', slug: 'beta', name: 'Beta' }
  const hub = { id: 'ws-c', slug: 'hub', name: 'Hub' }
  const byKey = { kind: 'api_key', accountId: 'account-1', name: 'Editor Person', credential: { kind: 'api_key', name: 'Laptop agent', deleted: false } }

  function linkChange(id: string, overrides: Record<string, unknown>) {
    return {
      id,
      action: 'created',
      kind: 'relates_to',
      label: 'Relates to',
      direction: 'outgoing',
      createdAt: '2026-11-20T00:00:00.000Z',
      far: { deleted: false, restricted: false, id: 'w-2', workspace: alpha, type: 'test_widget', title: 'Second widget', status: 'open', archived: false },
      provenance: { actor: byKey, surface: 'mcp', summary: 'Same supplier, per the contract', sources: ['https://example.com/contract', 'VEL-581'] },
      ...overrides,
    }
  }

  it('shows who linked or unlinked what, and why, and never a restricted record’s title', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/link-changes', (request) =>
      new URLSearchParams(request.query).get('cursor') === 'next-1'
        ? Response.json({ changes: [linkChange('c-4', { action: 'deleted', far: { deleted: true }, label: 'relates_to', provenance: null })], nextCursor: null })
        : Response.json({
            changes: [
              linkChange('c-1', {}),
              linkChange('c-2', {
                action: 'deleted',
                // Anything more than the workspace is never shown, even if a server sent it.
                far: { deleted: false, restricted: true, workspace: beta, title: 'Hidden title', id: 'hidden-id' },
                provenance: { actor: { kind: 'account', accountId: 'account-1', name: 'Editor Person', credential: null }, surface: 'ui', summary: null, sources: [] },
              }),
              linkChange('c-3', {
                // A change from a record the person cannot see has no id.
                id: null,
                direction: 'incoming',
                kind: 'works_on',
                label: 'People on it',
                far: { deleted: false, restricted: true, workspace: hub },
                provenance: null,
              }),
            ],
            nextCursor: 'next-1',
          }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const changes = within(await screen.findByRole('region', { name: 'Link changes' }))
    // The content names each item: what happened, the label, the far end and the time.
    const [made, unlinked, incoming] = changeItems(await changes.findByRole('list', { name: 'Link changes' }))

    const first = within(made as HTMLElement)
    expect(first.getByText('Linked')).toBeInTheDocument()
    expect(first.getByText('Relates to')).toBeInTheDocument()
    expect(first.getByRole('link', { name: 'Second widget' })).toHaveAttribute('href', '/w/alpha/projects/w-2')
    expect(first.getByText('Editor Person, via key Laptop agent')).toBeInTheDocument()
    expect(first.getByText('via MCP')).toBeInTheDocument()
    expect(first.getByText('Same supplier, per the contract')).toBeInTheDocument()
    const sources = within(first.getByRole('list', { name: 'Sources' }))
    expect(sources.getByRole('link', { name: 'https://example.com/contract' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(sources.getByText('VEL-581').closest('a')).toBeNull()

    const second = within(unlinked as HTMLElement)
    expect(second.getByText('Unlinked')).toBeInTheDocument()
    expect(second.getByText('Restricted record in Beta').closest('a')).toBeNull()
    expect(second.getByText('Editor Person')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Hidden title')
    expect(document.body.innerHTML).not.toContain('hidden-id')

    // Made from a record the person cannot see: no who, where from, why or from what.
    const third = within(incoming as HTMLElement)
    expect(third.getByText('Restricted record in Hub')).toBeInTheDocument()
    expect(third.getByText('Made from a record you cannot see, so who made it and why are hidden.')).toBeInTheDocument()
    expect(third.queryByText(/^via /u)).toBeNull()
    expect(third.queryByRole('list', { name: 'Sources' })).toBeNull()

    await user.click(changes.getByRole('button', { name: 'Load more link changes' }))
    expect(await changes.findByText('a deleted record')).toBeInTheDocument()
    expect(changes.queryByRole('button', { name: 'Load more link changes' })).toBeNull()
  })

  it('shows a notice when loading more is refused or fails, and keeps what it shows', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/link-changes', (request) => {
      const cursor = new URLSearchParams(request.query).get('cursor')

      if (cursor === 'refused') {
        return refusal(400, 'invalid_input')
      }

      return Response.json({ changes: [linkChange('c-1', {})], nextCursor: 'refused' })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const changes = within(await screen.findByRole('region', { name: 'Link changes' }))
    await user.click(await changes.findByRole('button', { name: 'Load more link changes' }))
    expect(await changes.findByRole('alert')).toHaveTextContent('Lumen could not load more link changes. Reload the page and try again.')
    expect(changeItems(changes.getByRole('list', { name: 'Link changes' }))).toHaveLength(1)

    api.on('GET', '/v1/workspaces/alpha/records/w-1/link-changes', (request) =>
      new URLSearchParams(request.query).get('cursor') === null ? Response.json({ changes: [linkChange('c-1', {})], nextCursor: 'broken' }) : Promise.reject(new TypeError('Failed to fetch')),
    )
    await user.click(changes.getByRole('button', { name: 'Load more link changes' }))
    expect(await changes.findByText(/Failed to fetch/u)).toBeInTheDocument()
  })

  it('says when the first read fails', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/link-changes', () => refusal(404, 'not_found'))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const changes = within(await screen.findByRole('region', { name: 'Link changes' }))
    expect(await changes.findByText(/^Could not load the link changes: /u)).toBeInTheDocument()
    expect(changes.queryByRole('list', { name: 'Link changes' })).toBeNull()
  })

  it('says when there are none, and reads them again after the Links panel removes a link', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json({
        outgoing: [
          {
            id: 'link-1',
            derived: false,
            kind: 'relates_to',
            label: 'Relates to',
            direction: 'outgoing',
            note: null,
            far: { restricted: false, id: 'w-2', workspace: alpha, type: 'test_widget', title: 'Second widget', status: 'open', archived: false },
          },
        ],
        incoming: [],
        truncated: false,
      }),
    )
    api.on('DELETE', '/v1/workspaces/alpha/records/w-1/links/link-1', () => new Response(null, { status: 204 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const changes = within(await screen.findByRole('region', { name: 'Link changes' }))
    expect(await changes.findByText('No link changes.')).toBeInTheDocument()
    const before = api.sent('GET', '/v1/workspaces/alpha/records/w-1/link-changes').length

    api.on('GET', '/v1/workspaces/alpha/records/w-1/link-changes', () => Response.json({ changes: [linkChange('c-1', { action: 'deleted' })], nextCursor: null }))
    const links = within(screen.getByRole('region', { name: 'Links' }))
    await user.click(await links.findByRole('button', { name: 'Remove' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove the link to Second widget?' })
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await changes.findByText('Unlinked')).toBeInTheDocument()
    expect(api.sent('GET', '/v1/workspaces/alpha/records/w-1/link-changes').length).toBeGreaterThan(before)
  })
})

describe('a viewer', () => {
  it('sees no controls that change records', async () => {
    widgetApi('beta')
    renderApp(fakeSessionSource({ session }), '/w/beta/projects')

    expect(await screen.findByRole('link', { name: 'First widget' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'New' })).toBeNull()
  })

  it('sees a record without Edit, Archive, Restore or Revert, and cannot open the edit form', async () => {
    const api = widgetApi('beta')
    api.on('GET', '/v1/workspaces/beta/records/w-1/revisions', () => Response.json({ ...widgetHistory, hiddenCount: 2 }))
    const { router } = renderApp(fakeSessionSource({ session }), '/w/beta/projects/w-1')

    expect(await screen.findByRole('heading', { level: 1, name: 'First widget' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Archive|Restore/u })).toBeNull()

    // History shows, with no way to revert, and says how many revisions are hidden.
    const history = within(screen.getByRole('region', { name: 'History' }))
    expect(await history.findByRole('listitem', { name: 'Revision 1' })).toBeInTheDocument()
    expect(history.queryByRole('button', { name: 'Revert to this revision' })).toBeNull()
    expect(history.getByText('2 revisions are hidden. Only editors and owners see them.')).toBeInTheDocument()

    await router.navigate('/w/beta/projects/w-1/edit')
    expect(await screen.findByText(/only its editors and owners can change them/u)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
})

describe('the people directory', () => {
  const hubSession: Session = {
    ...session,
    workspaces: [...session.workspaces, { id: 'ws-c', slug: 'hub', name: 'Hub', role: 'editor' }],
  }

  const personType = {
    type: {
      name: 'person',
      statuses: ['active', 'left'],
      reviewIntervalMonths: 12,
      reviewIntervalField: null,
      hasClassification: true,
      fixedClassification: 'personal_information',
      ownerRequired: false,
      links: [],
      sortableDateFields: [],
      defaultSort: 'updated',
      listColumns: [],
      hiddenStatuses: [],
      editorOnlyStatuses: [],
      bodyRequired: false,
      acceptsAttachments: false,
      externalRefs: [],
      fieldsSchema: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', title: 'Work email' },
          manager: { type: 'string', title: 'Manager', 'x-lumen-person': true },
        },
        required: ['email'],
        additionalProperties: false,
      },
    },
    classifications: ['none', 'internal', 'personal_information'],
  }

  const people = [
    { id: 'person-1', title: 'Alex Example', workspace: { id: 'ws-c', slug: 'hub', name: 'Hub' } },
    { id: 'person-2', title: 'Bea Manager', workspace: { id: 'ws-c', slug: 'hub', name: 'Hub' } },
  ]

  function alex(overrides: Record<string, unknown> = {}) {
    return widget({
      id: 'person-1',
      workspaceId: 'ws-c',
      type: 'person',
      title: 'Alex Example',
      status: 'active',
      ownerId: null,
      body: '',
      fields: { email: 'alex@example.com', manager: 'person-2' },
      classification: 'personal_information',
      // What a Person can be asked about is their tags, from the Hub list (decision 39).
      tags: [{ id: 'tag-pg', name: 'Postgres', archived: false }],
      ...overrides,
    })
  }

  function peopleApi(): FakeApi {
    return stubApi({
      'GET /v1/record-types/person': () => Response.json(withDefaultLayout(personType)),
      'GET /v1/workspaces/hub/owner-candidates': () => Response.json({ candidates: people }),
      'GET /v1/workspaces/hub/records/person-1': () => Response.json({ record: alex() }),
      'GET /v1/workspaces/hub/records/person-1/links': () => Response.json(noLinks),
      'GET /v1/record-types': () => Response.json({ types: [{ name: 'person' }] }),
      'GET /v1/workspaces/hub/tags': () =>
        Response.json({ tags: [workspaceTag('tag-oncall', 'On-call', { workspaceId: 'ws-c' }), workspaceTag('tag-pg', 'Postgres', { workspaceId: 'ws-c', records: 1 })] }),
      'GET /v1/people/person-1': () =>
        Response.json({
          person: alex(),
          owned: [{ id: 'w-1', workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha' }, type: 'test_widget', title: 'First project', status: 'active', reviewBy: '2027-01-15' }],
          ownedTruncated: false,
          hasAccount: true,
          kelpie: [
            { workspace: { slug: 'alpha', name: 'Alpha' }, kelpieWorkspaceName: 'Garden Works', match: { kind: 'matched', member: { name: 'Alex in Kelpie', role: 'admin' } } },
            { workspace: { slug: 'beta', name: 'Beta' }, kelpieWorkspaceName: null, match: { kind: 'unavailable', reason: 'not_checked', message: 'Lumen does not know which Kelpie workspace this connection reaches.' } },
            { workspace: { slug: 'gamma', name: 'Gamma' }, kelpieWorkspaceName: 'Gamma Kelpie', match: { kind: 'no_match' } },
            { workspace: { slug: 'delta', name: 'Delta' }, kelpieWorkspaceName: 'Delta Kelpie', match: { kind: 'ambiguous' } },
          ],
        }),
    })
  }

  it('lists the Persons of the workspace the People section is opened in', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/person', () => Response.json(withDefaultLayout(personType)))
    api.on('GET', '/v1/workspaces/alpha/records', () => page([alex({ workspaceId: 'ws-1' })]))
    renderApp(fakeSessionSource({ session }), '/w/alpha/people')

    expect(await screen.findByRole('link', { name: 'Alex Example' })).toHaveAttribute('href', '/w/alpha/people/person-1')
    expect(lastListQuery(api, 'alpha').get('type')).toBe('person')
    expect(api.sent('GET', '/v1/workspaces/hub/records')).toHaveLength(0)
  })

  it('offers no upload on a Person, whose type takes no files (VEL-530)', async () => {
    const api = peopleApi()
    api.on('GET', '/v1/workspaces/hub/records/person-1/attachments', () => Response.json(noAttachments))
    renderApp(fakeSessionSource({ session: hubSession }), '/w/hub/people/person-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    expect(await panel.findByText('This kind of record takes no files.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull()
  })

  it('shows a Person with their tags, manager, account and what they own', async () => {
    peopleApi()
    renderApp(fakeSessionSource({ session: hubSession }), '/w/hub/people/person-1')

    expect(await screen.findByRole('heading', { level: 1, name: 'Alex Example' })).toBeInTheDocument()
    const fields = within(screen.getByRole('region', { name: 'Fields' }))
    expect(within(fields.getByRole('list', { name: 'Tags' })).getByText('Postgres')).toBeInTheDocument()
    expect(fields.getByText('Bea Manager')).toBeInTheDocument()
    expect(fields.getByText('Personal information')).toBeInTheDocument()

    const owns = within(await screen.findByRole('region', { name: 'Owns' }))
    expect(await owns.findByRole('link', { name: 'First project' })).toHaveAttribute('href', '/w/alpha/projects/w-1')
    expect(owns.getByText('Test widget in Alpha')).toBeInTheDocument()
    expect(owns.getByText('A member of this workspace signs in with this work email.')).toBeInTheDocument()

    // VEL-561: the Kelpie user in each connection, and a connection Lumen cannot read says why.
    const kelpie = within(owns.getByRole('list', { name: 'Kelpie users' }))
    expect(kelpie.getByText('Kelpie (Garden Works, for Alpha): Alex in Kelpie, admin.')).toBeInTheDocument()
    expect(kelpie.getByText(/^Kelpie for Beta: Lumen cannot read the Kelpie users\. Lumen does not know/u)).toBeInTheDocument()
    expect(kelpie.getByText('Kelpie (Gamma Kelpie, for Gamma): No Kelpie user with this email.')).toBeInTheDocument()
    expect(kelpie.getByText('Kelpie (Delta Kelpie, for Delta): More than one Kelpie user has this email, so Lumen matches none of them.')).toBeInTheDocument()
  })

  it('shows a Person with no word of Kelpie when the instance has none (VEL-763)', async () => {
    const api = peopleApi()
    api.on('GET', '/v1/people/person-1', () => Response.json({ person: alex(), owned: [], ownedTruncated: false, hasAccount: true }))
    renderApp(fakeSessionSource({ session: hubSession }), '/w/hub/people/person-1')

    const owns = within(await screen.findByRole('region', { name: 'Owns' }))
    expect(await owns.findByText('A member of this workspace signs in with this work email.')).toBeInTheDocument()
    expect(owns.queryByRole('list', { name: 'Kelpie users' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/kelpie/iu)
  })

  it('names an owned record whose type no served section lists, with no link to it', async () => {
    const api = peopleApi()
    api.on('GET', '/v1/people/person-1', () =>
      Response.json({
        person: alex(),
        owned: [{ id: 'g-1', workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha' }, type: 'test_gadget', title: 'Loose gadget', status: 'open', reviewBy: null }],
        ownedTruncated: false,
        hasAccount: false,
        kelpie: [],
      }),
    )
    renderApp(fakeSessionSource({ session: hubSession }), '/w/hub/people/person-1')

    const owns = within(await screen.findByRole('region', { name: 'Owns' }))
    expect(await owns.findByText('Loose gadget')).toBeInTheDocument()
    expect(owns.getByText('Test gadget in Alpha')).toBeInTheDocument()
    expect(owns.queryByRole('link', { name: 'Loose gadget' })).toBeNull()
  })

  it('creates a Person with the fixed classification, tags from the Hub list and a manager', async () => {
    const api = peopleApi()
    api.on('POST', '/v1/workspaces/hub/records', () => Response.json({ record: alex() }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session: hubSession }), '/w/hub/people/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Alex Example')
    expect(screen.queryByRole('combobox', { name: 'Classification' })).toBeNull()
    expect(screen.getByText('Every record of this kind has this classification.')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Work email' }), 'alex@example.com')
    // The old free-text field is gone: tags replace it.
    expect(screen.queryByRole('button', { name: 'Add to capabilities' })).toBeNull()
    const tags = within(screen.getByRole('group', { name: 'Tags (optional)' }))
    await user.click(tags.getByRole('combobox', { name: 'Tags' }))
    await user.click(tags.getByRole('option', { name: 'On-call' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Manager (optional)' }), 'person-2')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/hub/records')).toHaveLength(1))
    expect(api.sent('POST', '/v1/workspaces/hub/records')[0]?.body).toMatchObject({
      type: 'person',
      title: 'Alex Example',
      classification: 'personal_information',
      fields: { email: 'alex@example.com', manager: 'person-2' },
      tagIds: ['tag-oncall'],
    })
  })
})

describe('the links panel', () => {
  const alpha = { id: 'ws-1', slug: 'alpha', name: 'Alpha' }
  const hub = { id: 'ws-c', slug: 'hub', name: 'Hub' }
  const beta = { id: 'ws-2', slug: 'beta', name: 'Beta' }

  const links = {
    outgoing: [
      {
        id: null,
        derived: true,
        kind: 'owned_by',
        label: 'Owner',
        direction: 'outgoing',
        note: null,
        far: { restricted: false, id: 'person-1', workspace: hub, type: 'person', title: 'Alex Example', status: 'active', archived: false },
      },
      {
        id: 'link-1',
        derived: false,
        kind: 'relates_to',
        label: 'Relates to',
        direction: 'outgoing',
        note: 'Same supplier',
        far: { restricted: false, id: 'w-2', workspace: alpha, type: 'test_widget', title: 'Second widget', status: 'open', archived: true },
      },
      {
        id: 'link-2',
        derived: false,
        kind: 'relates_to',
        label: 'Relates to',
        direction: 'outgoing',
        note: null,
        // Anything more than the workspace is never shown, even if a server sent it.
        far: { restricted: true, workspace: beta, title: 'Hidden title', id: 'hidden-id' },
      },
    ],
    incoming: [
      {
        // A link from a record the person cannot see carries no id.
        id: null,
        derived: false,
        kind: 'relates_to',
        label: 'Related from',
        direction: 'incoming',
        note: null,
        far: { restricted: true, workspace: beta },
      },
      {
        // A Person the person cannot open: a restricted record in its workspace, with no name.
        id: null,
        derived: false,
        kind: 'works_on',
        label: 'People on it',
        direction: 'incoming',
        note: null,
        far: { restricted: true, workspace: hub },
      },
    ],
    truncated: false,
  }

  function linksApi(slug = 'alpha'): FakeApi {
    const api = widgetApi(slug)
    api.on('GET', `/v1/workspaces/${slug}/records/w-1/links`, () => Response.json(links))
    return api
  }

  it('groups links by label, links to a far end it can see, marks it archived, and shows a restricted one by its workspace only', async () => {
    linksApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Links' }))
    expect(await panel.findByRole('heading', { level: 3, name: 'Relates to' })).toBeInTheDocument()
    expect(panel.getByRole('heading', { level: 3, name: 'Related from' })).toBeInTheDocument()
    expect(panel.getByRole('heading', { level: 3, name: 'Owner' })).toBeInTheDocument()

    const second = panel.getByRole('link', { name: 'Second widget' })
    expect(second).toHaveAttribute('href', '/w/alpha/projects/w-2')
    expect(within(second.closest('li') as HTMLElement).getByText('Archived')).toBeInTheDocument()
    expect(panel.getByText('Same supplier')).toBeInTheDocument()

    const restricted = panel.getAllByText('Restricted record in Beta')
    expect(restricted).toHaveLength(2)
    expect(restricted.every((element) => element.closest('a') === null)).toBe(true)
    expect(document.body).not.toHaveTextContent('Hidden title')
    expect(document.body.innerHTML).not.toContain('hidden-id')

    const person = panel.getByText('Restricted record in Hub')
    expect(person.closest('a')).toBeNull()

    // Only the links this record makes can be removed here: not the owner, not an incoming link.
    expect(panel.getAllByRole('button', { name: 'Remove' })).toHaveLength(2)
  })

  it('adds a link: a kind, a record found by typing part of its title, and a note', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/search/suggest', () =>
      Response.json({ suggestions: [suggestedWidget('w-1', 'First widget', alpha), suggestedWidget('w-9', 'Far widget', beta)] }),
    )
    api.on('POST', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json(
        { link: { ...links.outgoing[1], id: 'link-9', note: 'Shared', far: { restricted: false, id: 'w-9', workspace: beta, type: 'test_widget', title: 'Far widget', status: 'open', archived: false } } },
        { status: 201 },
      ),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    expect(form.getByRole('button', { name: 'Add link' })).toBeDisabled()
    await user.type(form.getByRole('combobox', { name: 'Record' }), 'wid')
    const far = await form.findByRole('option', { name: /Far widget/u })
    expect(far).toHaveTextContent('Beta')
    // A record cannot link to itself, so it is not offered.
    expect(form.queryByRole('option', { name: /First widget/u })).toBeNull()
    // Asked for the target type only, from every workspace.
    expect(new URLSearchParams(api.sent('GET', '/v1/search/suggest').at(-1)?.query ?? '')).toEqual(new URLSearchParams({ q: 'wid', type: 'test_widget' }))

    await user.click(far)
    expect(form.getByRole('group', { name: 'Record' })).toHaveTextContent('Far widget (Beta)')
    await user.type(form.getByRole('textbox', { name: 'Note (optional)' }), ' Shared ')
    await user.click(form.getByRole('button', { name: 'Add link' }))

    expect(await screen.findByText('Linked to Far widget.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/links').map((request) => request.body)).toEqual([{ targetId: 'w-9', kind: 'relates_to', note: 'Shared' }])
    // The links are read again after the change, and the picker is ready for another.
    expect(api.sent('GET', '/v1/workspaces/alpha/records/w-1/links').length).toBeGreaterThan(1)
    expect(form.getByRole('combobox', { name: 'Record' })).toHaveValue('')
  })

  it('picks a record with the keyboard, keeps focus, and Enter never submits the form', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/search/suggest', () =>
      Response.json({ suggestions: [suggestedWidget('w-8', 'Near widget', alpha), suggestedWidget('w-9', 'Far widget', beta)] }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    // Clicking the label puts the person in the field.
    await user.click(form.getByText('Record', { selector: 'label' }))
    const box = form.getByRole('combobox', { name: 'Record' })
    expect(box).toHaveFocus()
    await user.keyboard('widget')
    await form.findByRole('option', { name: /Near widget/u })
    expect(screen.getByText('2 suggestions.')).toBeInTheDocument()
    // Enter with nothing highlighted picks nothing.
    await user.keyboard('{Enter}')
    expect(form.queryByRole('group', { name: 'Record' })).toBeNull()
    expect(box).toHaveValue('widget')

    // A highlight does not survive leaving the field, so Enter on return picks nothing unseen.
    await user.keyboard('{ArrowDown}')
    await user.tab()
    await user.click(box)
    expect(box).not.toHaveAttribute('aria-activedescendant')
    await user.keyboard('{Enter}')
    expect(form.queryByRole('group', { name: 'Record' })).toBeNull()

    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(box).toHaveAttribute('aria-activedescendant', expect.stringContaining('w-9'))
    await user.keyboard('{Enter}')

    expect(form.getByRole('group', { name: 'Record' })).toHaveTextContent('Far widget (Beta)')
    // Focus moves to the button that changes the pick, not to the top of the page.
    expect(form.getByRole('button', { name: 'Change the record' })).toHaveFocus()
    expect(api.sent('POST', '/v1/workspaces/alpha/records/w-1/links')).toHaveLength(0)
    expect(form.getByRole('button', { name: 'Add link' })).toBeEnabled()
  })

  it('changes a picked record, and the field gets focus back', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/search/suggest', () => Response.json({ suggestions: [suggestedWidget('w-9', 'Far widget', beta)] }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    await user.type(form.getByRole('combobox', { name: 'Record' }), 'far')
    await user.click(await form.findByRole('option', { name: /Far widget/u }))
    await user.click(form.getByRole('button', { name: 'Change the record' }))

    const box = form.getByRole('combobox', { name: 'Record' })
    expect(box).toHaveFocus()
    expect(box).toHaveValue('')
    expect(form.getByRole('button', { name: 'Add link' })).toBeDisabled()
  })

  it('says when no record matches, and when the records could not load', async () => {
    const api = widgetApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    const box = form.getByRole('combobox', { name: 'Record' })
    await user.type(box, 'zzz')
    expect(await form.findByText('No test widget has a title that matches.', { selector: 'p:not(.sr-only)' })).toBeInTheDocument()

    api.on('GET', '/v1/search/suggest', () => refusal(429, 'rate_limited'))
    await user.type(box, 'q')
    expect(await form.findByText('Could not load records: Too many requests. Wait a minute and try again.')).toBeInTheDocument()
  })

  it('names the target type when two kinds of link share a label, and searches that type’s records', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () =>
      Response.json(withDefaultLayout({
        ...widgetType,
        type: {
          ...widgetType.type,
          links: [
            { kind: 'relates_to', targetType: 'test_widget', label: 'Relates to', inverseLabel: 'Related from' },
            { kind: 'relates_to', targetType: 'person', label: 'Relates to', inverseLabel: 'Related widgets' },
          ],
        },
      })),
    )
    api.on('GET', '/v1/search/suggest', () => Response.json({ suggestions: [suggestedWidget('w-9', 'Far widget', beta)] }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    const kind = form.getByRole('combobox', { name: 'Kind of link' })
    expect(within(kind).getAllByRole('option').map((option) => option.textContent)).toEqual(['Relates to (Test widget)', 'Relates to (Person)'])

    // A record picked for one kind is dropped when the kind changes.
    await user.type(form.getByRole('combobox', { name: 'Record' }), 'far')
    await user.click(await form.findByRole('option', { name: /Far widget/u }))
    await user.selectOptions(kind, 'Relates to (Person)')
    expect(form.queryByRole('group', { name: 'Record' })).toBeNull()

    await user.type(form.getByRole('combobox', { name: 'Record' }), 'sam')
    await waitFor(() => expect(new URLSearchParams(api.sent('GET', '/v1/search/suggest').at(-1)?.query ?? '').get('type')).toBe('person'))
    expect(new URLSearchParams(api.sent('GET', '/v1/search/suggest').at(-1)?.query ?? '').get('q')).toBe('sam')
  })

  it('shows a refusal to add a link as a readable message', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/search/suggest', () => Response.json({ suggestions: [suggestedWidget('w-9', 'Far widget', beta)] }))
    api.on('POST', '/v1/workspaces/alpha/records/w-1/links', () => refusal(409, 'link_exists'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add a link' }))
    await user.type(form.getByRole('combobox', { name: 'Record' }), 'far')
    await user.click(await form.findByRole('option', { name: /Far widget/u }))
    await user.click(form.getByRole('button', { name: 'Add link' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('These records are already linked that way.')
  })

  it('removes a link after confirming', async () => {
    const api = linksApi()
    api.on('DELETE', '/v1/workspaces/alpha/records/w-1/links/link-1', () => new Response(null, { status: 204 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Links' }))
    const item = (await panel.findByRole('link', { name: 'Second widget' })).closest('li') as HTMLElement
    await user.click(within(item).getByRole('button', { name: 'Remove' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove the link to Second widget?' })
    expect(api.sent('DELETE', '/v1/workspaces/alpha/records/w-1/links/link-1')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByText('Removed the link to Second widget.')).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/workspaces/alpha/records/w-1/links/link-1')).toHaveLength(1)
  })

  it('gives a viewer the links with no controls to change them', async () => {
    linksApi('beta')
    renderApp(fakeSessionSource({ session }), '/w/beta/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Links' }))
    expect(await panel.findByRole('link', { name: 'Second widget' })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Add a link' })).toBeNull()
  })

  it('names a far end whose type no served section lists, with no link to it', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json({
        ...noLinks,
        outgoing: [{ ...links.outgoing[1], far: { restricted: false, id: 'g-1', workspace: alpha, type: 'test_gadget', title: 'Loose gadget', status: 'open', archived: false } }],
      }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Links' }))
    expect(await panel.findByText('Loose gadget')).toBeInTheDocument()
    expect(panel.queryByRole('link', { name: 'Loose gadget' })).toBeNull()
    expect(document.body.innerHTML).not.toContain('/g-1')
  })

  it('shows an owner the candidates leave out from the owner link: an archived Person by name, or a restricted record', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ ownerId: 'person-9' }) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json({
        ...noLinks,
        outgoing: [{ ...links.outgoing[0], far: { restricted: false, id: 'person-9', workspace: hub, type: 'person', title: 'Former Person', status: 'left', archived: true } }],
      }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const fields = within(await screen.findByRole('region', { name: 'Fields' }))
    const owner = (await fields.findByText('Owner')).closest('div') as HTMLElement
    expect(await within(owner).findByText('Former Person')).toBeInTheDocument()
    expect(within(owner).getByText('Archived')).toBeInTheDocument()
    expect(within(owner).queryByText('A person you cannot see')).toBeNull()
  })

  it('shows an owner the person cannot open as a restricted record in its workspace', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ ownerId: 'person-9' }) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json({ ...noLinks, outgoing: [{ ...links.outgoing[0], far: { restricted: true, workspace: hub } }] }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const fields = within(await screen.findByRole('region', { name: 'Fields' }))
    const owner = (await fields.findByText('Owner')).closest('div') as HTMLElement
    expect(await within(owner).findByText('Restricted record in Hub')).toBeInTheDocument()
  })

  it('shows an owner the person cannot see, and who is not a current Person, as a restricted record in its workspace', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ ownerId: 'person-9' }) }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1/links', () =>
      Response.json({ ...noLinks, outgoing: [{ ...links.outgoing[0], far: { restricted: true, workspace: hub } }] }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const fields = within(await screen.findByRole('region', { name: 'Fields' }))
    const owner = (await fields.findByText('Owner')).closest('div') as HTMLElement
    expect(await within(owner).findByText('Restricted record in Hub')).toBeInTheDocument()
  })
})

describe('attachments (VEL-530)', () => {
  const ATTACHMENTS = '/v1/workspaces/alpha/records/w-1/attachments'

  it('lists files with size, uploader and time, each a download link, and loads only attachment images in the body', async () => {
    const api = widgetApi()
    api.on('GET', ATTACHMENTS, () => Response.json({ ...noAttachments, attachments: [attachment('att-1')] }))
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () =>
      Response.json({
        record: widget({
          body: '![diagram](/v1/workspaces/alpha/records/w-1/attachments/att-2) ![logo](https://example.com/logo.png) ![elsewhere](/v1/workspaces/alpha/records/w-2/attachments/att-3)',
        }),
      }),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    const link = await panel.findByRole('link', { name: 'Contract.pdf' })
    expect(link).toHaveAttribute('href', `${ATTACHMENTS}/att-1`)
    expect(panel.getByText(/1\.5 KiB · added by Editor Person on/u)).toBeInTheDocument()
    // The upload and its limit are behind this button, in a dialog.
    expect(panel.getByRole('button', { name: 'Attach a file' })).toBeInTheDocument()

    const body = within(screen.getByRole('region', { name: 'Body' }))
    const image = body.getByRole('img', { name: 'diagram' })
    expect(image).toHaveAttribute('src', '/v1/workspaces/alpha/records/w-1/attachments/att-2')
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer')
    // An image from another site still never loads.
    expect(body.getByText('Image: logo (https://example.com/logo.png)')).toBeInTheDocument()
    // Another record's attachment stays text too, so one body cannot send every reader elsewhere.
    expect(body.getByText('Image: elsewhere (/v1/workspaces/alpha/records/w-2/attachments/att-3)')).toBeInTheDocument()
    expect(document.querySelectorAll('.markdown img')).toHaveLength(1)
  })

  it('uploads a chosen file as multipart, says so, and reads the list again', async () => {
    const api = widgetApi()
    api.on('POST', ATTACHMENTS, () => {
      api.on('GET', ATTACHMENTS, () => Response.json({ ...noAttachments, attachments: [attachment('att-1')] }))
      return Response.json({ attachment: attachment('att-1') }, { status: 201 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    expect(screen.queryByRole('form', { name: 'Attach a file' })).toBeNull()
    await user.click(await panel.findByRole('button', { name: 'Attach a file' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Attach a file' }))
    expect(dialog.getByText('Files up to 25 MiB. Anyone who can see this record can download them.')).toBeInTheDocument()
    const form = within(dialog.getByRole('form', { name: 'Attach a file' }))
    await user.upload(form.getByLabelText('File'), new File(['%PDF-1.7 bytes'], 'Contract.pdf', { type: 'application/pdf' }))
    await user.click(form.getByRole('button', { name: 'Attach' }))

    expect(await screen.findByText('Attached Contract.pdf.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Attach a file' })).toBeNull()
    const body = api.sent('POST', ATTACHMENTS)[0]?.body

    if (!(body instanceof FormData)) {
      throw new Error('The upload was not sent as a form')
    }

    const file = body.get('file')

    if (!(file instanceof File)) {
      throw new Error('The form held no file')
    }

    expect(file.name).toBe('Contract.pdf')
    expect([...body.keys()]).toEqual(['file'])
    expect(await within(screen.getByRole('region', { name: 'Attachments' })).findByRole('link', { name: 'Contract.pdf' })).toBeInTheDocument()
  })

  it('refuses a file over the limit before sending it, and words the server’s refusals', async () => {
    const api = widgetApi()
    api.on('GET', ATTACHMENTS, () => Response.json({ ...noAttachments, maxBytes: 10 }))
    api.on('POST', ATTACHMENTS, () => refusal(409, 'archived'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    await user.click(await panel.findByRole('button', { name: 'Attach a file' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Attach a file' }))
    const form = within(dialog.getByRole('form', { name: 'Attach a file' }))
    await user.upload(form.getByLabelText('File'), new File(['more than ten bytes'], 'big.pdf', { type: 'application/pdf' }))
    await user.click(form.getByRole('button', { name: 'Attach' }))
    expect(await dialog.findByText('That file is larger than Lumen accepts. Attach a file of at most 10 bytes.')).toBeInTheDocument()
    expect(api.sent('POST', ATTACHMENTS)).toHaveLength(0)

    await user.upload(form.getByLabelText('File'), new File(['small'], 'small.pdf', { type: 'application/pdf' }))
    await user.click(form.getByRole('button', { name: 'Attach' }))
    // A refusal stays in the dialog, so another file can be picked.
    expect(await dialog.findByText('This record is archived. Restore it before adding or removing files.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Attach a file' })).toBeInTheDocument()

    // Closing the dialog forgets the refusal and the chosen file.
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Attach a file' })).toBeNull()
    await user.click(panel.getByRole('button', { name: 'Attach a file' }))
    const reopened = within(await screen.findByRole('dialog', { name: 'Attach a file' }))
    expect(reopened.queryByRole('alert')).toBeNull()
    expect(reopened.getByRole('button', { name: 'Attach' })).toBeDisabled()
  })

  it('removes a file after confirming', async () => {
    const api = widgetApi()
    api.on('GET', ATTACHMENTS, () => Response.json({ ...noAttachments, attachments: [attachment('att-1')] }))
    api.on('DELETE', `${ATTACHMENTS}/att-1`, () => {
      api.on('GET', ATTACHMENTS, () => Response.json(noAttachments))
      return new Response(null, { status: 204 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    await user.click(await panel.findByRole('button', { name: 'Remove Contract.pdf' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove Contract.pdf?' })
    expect(api.sent('DELETE', `${ATTACHMENTS}/att-1`)).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByText('Removed Contract.pdf.')).toBeInTheDocument()
    expect(api.sent('DELETE', `${ATTACHMENTS}/att-1`)).toHaveLength(1)
    expect(await panel.findByText('No attachments yet.')).toBeInTheDocument()
  })

  it('gives a viewer the files with no controls', async () => {
    const api = widgetApi('beta')
    api.on('GET', '/v1/workspaces/beta/records/w-1/attachments', () => Response.json({ ...noAttachments, attachments: [attachment('att-1')] }))
    renderApp(fakeSessionSource({ session }), '/w/beta/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    expect(await panel.findByRole('link', { name: 'Contract.pdf' })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /Remove/u })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull()
  })

  it('offers no controls on an archived record', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ archivedAt: '2026-11-21T00:00:00.000Z' }) }))
    api.on('GET', ATTACHMENTS, () => Response.json({ ...noAttachments, attachments: [attachment('att-1')] }))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    expect(await panel.findByRole('link', { name: 'Contract.pdf' })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /Remove/u })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull()
  })

  it('uploads an image pasted into a saved record’s body, and puts its markdown where the cursor was', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ body: 'Before after' }) }))
    api.on('POST', ATTACHMENTS, () => Response.json({ attachment: attachment('att-9', { fileName: 'shot.png', contentType: 'image/png' }) }, { status: 201 }))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const editor = await screen.findByRole('textbox', { name: 'Body' })
    expect(screen.getByText(/Paste or drop a PNG, JPEG, GIF or WebP image to attach it here\./u)).toBeInTheDocument()
    ;(editor as HTMLTextAreaElement).setSelectionRange(7, 7)
    fireEvent.paste(editor, { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })

    await waitFor(() => expect(editor).toHaveValue('Before ![shot.png](/v1/workspaces/alpha/records/w-1/attachments/att-9)after'))
    expect(api.sent('POST', ATTACHMENTS)).toHaveLength(1)
  })

  it('leaves a pasted PDF to the browser, and says why a pasted image failed', async () => {
    const api = widgetApi()
    const limitLoaded = attachmentLimit(api)
    api.on('POST', ATTACHMENTS, () => refusal(413, 'too_large'))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const editor = await screen.findByRole('textbox', { name: 'Body' })
    await limitLoaded()
    fireEvent.paste(editor, { clipboardData: { files: [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })] } })
    expect(api.sent('POST', ATTACHMENTS)).toHaveLength(0)

    fireEvent.paste(editor, { clipboardData: { files: [new File(['png'], 'huge.png', { type: 'image/png' })] } })
    expect(await screen.findByText('huge.png: That file is larger than Lumen accepts. Attach a file of at most 25 MiB.')).toBeInTheDocument()
  })

  it('says to save first when an image is pasted into a record being created', async () => {
    const api = widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    const editor = await screen.findByRole('textbox', { name: 'Body' })
    expect(screen.getByText(/You can paste or drop images once the record is saved\./u)).toBeInTheDocument()
    fireEvent.paste(editor, { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })

    expect(await screen.findByText('Save the record first. Then edit it to paste or drop images into the body.')).toBeInTheDocument()
    expect(api.requests.filter((request) => request.path.endsWith('/attachments'))).toHaveLength(0)
    expect(editor).toHaveValue('')
  })

  it('uploads an image dropped into the body, and keeps the text read-only until it is in', async () => {
    const api = widgetApi()
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ body: 'Start' }) }))
    let finish: (response: Response) => void = () => undefined
    const limitLoaded = attachmentLimit(api)
    api.on('POST', ATTACHMENTS, () => new Promise<Response>((resolve) => (finish = resolve)))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const editor = await screen.findByRole('textbox', { name: 'Body' })
    await limitLoaded()
    ;(editor as HTMLTextAreaElement).setSelectionRange(5, 5)
    fireEvent.drop(editor, { dataTransfer: { files: [new File(['gif'], 'drop.gif', { type: 'image/gif' })] } })

    expect(await screen.findByText('Uploading the image…')).toBeInTheDocument()
    expect(editor).toHaveAttribute('readonly')
    await act(async () => finish(Response.json({ attachment: attachment('att-7', { fileName: 'drop.gif', contentType: 'image/gif' }) }, { status: 201 })))

    await waitFor(() => expect(editor).toHaveValue('Start![drop.gif](/v1/workspaces/alpha/records/w-1/attachments/att-7)'))
    expect(editor).not.toHaveAttribute('readonly')
  })

  it('refuses a pasted image over the limit before sending it, naming the limit', async () => {
    const api = widgetApi()
    const limitLoaded = attachmentLimit(api, 4)
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const editor = await screen.findByRole('textbox', { name: 'Body' })
    await limitLoaded()
    fireEvent.paste(editor, { clipboardData: { files: [new File(['too many bytes'], 'big.png', { type: 'image/png' })] } })

    expect(await screen.findByText('big.png: That file is larger than Lumen accepts. Attach a file of at most 4 bytes.')).toBeInTheDocument()
    expect(api.sent('POST', ATTACHMENTS)).toHaveLength(0)
  })

  it('says when Lumen is busy with other uploads', async () => {
    const api = widgetApi()
    api.on('POST', ATTACHMENTS, () => Response.json({ error: 'uploads_busy' }, { status: 429, headers: { 'retry-after': '5' } }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'Attachments' }))
    await user.click(await panel.findByRole('button', { name: 'Attach a file' }))
    const form = within(await screen.findByRole('form', { name: 'Attach a file' }))
    await user.upload(form.getByLabelText('File'), new File(['small'], 'small.pdf', { type: 'application/pdf' }))
    await user.click(form.getByRole('button', { name: 'Attach' }))
    expect(await screen.findByText('Lumen is busy with other uploads. Wait a few seconds and try again.')).toBeInTheDocument()
  })
})


describe('a field that holds contracting entities (ADR-0025)', () => {
  const entityType = structuredClone(widgetType)
  Object.assign(entityType.type, { listColumns: ['parties'] })
  Object.assign(entityType.type.fieldsSchema.properties, {
    parties: { type: 'array', title: 'Parties', items: { type: 'string', 'x-lumen-contracting-entity': true } },
  })

  function entity(id: string, key: string, name: string, archived: boolean) {
    return { id, key, name, archived, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }
  }

  const entities = [entity('ce-1', 'north', 'North', false), entity('ce-2', 'south', 'South', true), entity('ce-3', 'east', 'East', true), entity('ce-4', 'west', 'West', false)]
  const held = widget({ fields: { colour: 'sea_green', parties: ['north', 'south', 'gone'] } })

  function entityApi(): FakeApi {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(entityType)))
    api.on('GET', '/v1/contracting-entities', () => Response.json({ contractingEntities: entities }))
    api.on('GET', '/v1/workspaces/alpha/records', () => page([held]))
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: held }))
    return api
  }

  it('shows names in the list and on the record, falling back to the key, and reads archived entries too', async () => {
    const api = entityApi()
    const { unmount } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    const row = (await screen.findByRole('link', { name: 'First widget' })).closest('tr') as HTMLElement
    expect(within(row).getByText('North, South, gone')).toBeInTheDocument()
    expect(api.sent('GET', '/v1/contracting-entities').every((request) => request.query === 'includeArchived=true')).toBe(true)
    unmount()

    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')
    expect(await screen.findByText('North, South, gone')).toBeInTheDocument()
  })

  it('shows a value saved before the list was data, held as one text value, by its name or as written', async () => {
    const api = entityApi()
    api.on('GET', '/v1/workspaces/alpha/records', () => page([widget({ id: 'w-1', fields: { colour: 'red', parties: 'south' } }), widget({ id: 'w-2', title: 'Second widget', fields: { colour: 'red', parties: 'both' } })]))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    const first = (await screen.findByRole('link', { name: 'First widget' })).closest('tr') as HTMLElement
    const second = screen.getByRole('link', { name: 'Second widget' }).closest('tr') as HTMLElement
    expect(within(first).getByText('South')).toBeInTheDocument()
    expect(within(second).getByText('both')).toBeInTheDocument()
  })

  it('offers current entries and the archived ones the record holds, keeps an unticked one on offer, and sends the keys', async () => {
    const api = entityApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 4 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const picker = within(await screen.findByRole('group', { name: 'Parties (optional)' }))
    expect(picker.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)).toEqual(['North', 'South (archived)', 'West', 'gone (not in the list)'])
    expect(picker.getByRole('checkbox', { name: 'North' })).toBeChecked()
    expect(picker.queryByRole('checkbox', { name: /East/u })).toBeNull()

    await user.click(picker.getByRole('checkbox', { name: 'South (archived)' }))
    expect(picker.getByRole('checkbox', { name: 'South (archived)' })).not.toBeChecked()
    await user.click(picker.getByRole('checkbox', { name: 'West' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).toMatchObject({ fields: { colour: 'sea_green', parties: ['north', 'gone', 'west'] } })
  })

  it('shows the server’s problem with one entry on the picker', async () => {
    const api = entityApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () =>
      Response.json({ error: 'invalid_fields', issues: [{ path: 'fields.parties.2', message: 'Choose a current contracting entity' }] }, { status: 422 }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    await screen.findByRole('group', { name: 'Parties (optional)' })
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await within(screen.getByRole('group', { name: 'Parties (optional)' })).findByText('gone: Choose a current contracting entity')).toBeInTheDocument()
  })
})

describe('external references (VEL-557)', () => {
  const declared = [
    { provider: 'kelpie', providerDisplayName: 'Kelpie', objectType: 'company', objectTypeDisplayName: 'Company', label: 'Kelpie company', searchable: true, contacts: true },
    { provider: 'kelpie', providerDisplayName: 'Kelpie', objectType: 'deal', objectTypeDisplayName: 'Deal', label: 'Kelpie deal', searchable: true, contacts: false },
    { provider: 'kelpie', providerDisplayName: 'Kelpie', objectType: 'opportunity', objectTypeDisplayName: 'Opportunity', label: 'Kelpie opportunity', searchable: true, contacts: false },
  ]
  const referencingType = { ...widgetType, type: { ...widgetType.type, externalRefs: declared } }

  function externalRef(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      provider: 'kelpie',
      providerDisplayName: 'Kelpie',
      objectType: 'company',
      label: 'Kelpie company',
      externalId: 'com_1',
      displayName: 'Acme Hosting',
      summary: 'Our hosting provider',
      status: null,
      url: 'https://au.kelpiecrm.com/companies/com_1',
      goneAt: null,
      refreshedAt: '2026-11-20T00:00:00.000Z',
      createdAt: '2026-11-20T00:00:00.000Z',
      ...overrides,
    }
  }

  const refsPath = '/v1/workspaces/alpha/records/w-1/external-refs'

  function refsApi(refs: readonly unknown[]): FakeApi {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(referencingType)))
    api.on('GET', refsPath, () => Response.json({ refs, declared }))
    return api
  }

  it('shows each reference from its snapshot, grouped by provider, with a safe link and a badge for one that is gone', async () => {
    refsApi([
      externalRef('ref-1'),
      externalRef('ref-2', { displayName: 'Old deal', objectType: 'deal', label: 'Kelpie deal', summary: null, goneAt: '2026-11-21T00:00:00.000Z', url: 'javascript:alert(1)' }),
    ])
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    expect(await panel.findByRole('heading', { level: 3, name: 'Kelpie' })).toBeInTheDocument()
    expect(panel.getByText('Our hosting provider')).toBeInTheDocument()

    const open = panel.getAllByRole('link', { name: 'Open in Kelpie' })
    // The gone item's address is not http or https, so it gets no link.
    expect(open).toHaveLength(1)
    expect(open[0]).toHaveAttribute('href', 'https://au.kelpiecrm.com/companies/com_1')
    expect(open[0]).toHaveAttribute('rel', 'noopener noreferrer')
    expect(open[0]).toHaveAttribute('target', '_blank')

    const gone = panel.getByText('Old deal').closest('li') as HTMLElement
    expect(within(gone).getByText('Gone from Kelpie')).toBeInTheDocument()
    expect(document.body.innerHTML).not.toContain('javascript:')
  })

  it('shows the stage of a deal as a badge after its name, and none for an item with no stage (VEL-560)', async () => {
    refsApi([externalRef('ref-1'), externalRef('ref-2', { displayName: 'Acme renewal', objectType: 'deal', label: 'Kelpie deal', status: 'Proposal sent' })])
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    const deal = (await panel.findByText('Acme renewal')).closest('li') as HTMLElement
    const stage = within(deal).getByText('Proposal sent')
    expect(stage).toHaveAttribute('data-slot', 'badge')
    expect(stage).toHaveClass('bg-neutral-soft', 'text-neutral-ink')
    const name = within(deal).getByText('Acme renewal')
    expect(name.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const company = panel.getByText('Acme Hosting').closest('li') as HTMLElement
    expect(within(company).queryByText('Proposal sent')).toBeNull()
    expect(company.querySelector('[data-slot="badge"]')).toBeNull()
  })

  it('shows no panel for a type that takes no references', async () => {
    widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    expect(await screen.findByRole('region', { name: 'Links' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'External references' })).toBeNull()
  })

  it('keeps a reference to a system the instance no longer has: it shows and can be removed, and cannot be refreshed (VEL-763)', async () => {
    const api = widgetApi()
    const left = externalRef('ref-1', { provider: 'old_desk', providerDisplayName: 'old_desk', label: 'old_desk ticket', displayName: 'Printer offline' })
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: { ...widget(), externalRefs: [left] } }))
    // The type takes no references now, so its layout has no place for them.
    api.on('GET', refsPath, () => Response.json({ refs: [left], declared: [] }))
    api.on('DELETE', `${refsPath}/ref-1`, () => Response.json({ ref: left, revision: 4 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    expect(await panel.findByText('Printer offline')).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /refresh/iu })).toBeNull()
    expect(panel.queryByRole('form')).toBeNull()

    await user.click(panel.getByRole('button', { name: 'Remove' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Remove Printer offline?' })).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.sent('DELETE', `${refsPath}/ref-1`)).toHaveLength(1))
  })

  it('keeps the panel and its notice after the last reference to such a system is removed (VEL-763)', async () => {
    const api = widgetApi()
    const left = externalRef('ref-1', { provider: 'old_desk', providerDisplayName: 'old_desk', label: 'old_desk ticket', displayName: 'Printer offline' })
    let held = [left]
    api.on('GET', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: { ...widget({ revision: held.length === 0 ? 4 : 3 }), externalRefs: held } }))
    api.on('GET', refsPath, () => Response.json({ refs: held, declared: [] }))
    api.on('DELETE', `${refsPath}/ref-1`, () => {
      held = []
      return Response.json({ ref: left, revision: 4 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    await user.click(await panel.findByRole('button', { name: 'Remove' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Remove Printer offline?' })).getByRole('button', { name: 'Remove' }))

    // Read again once the record was, so what follows is the page after the change.
    await waitFor(() => expect(api.sent('GET', refsPath)).toHaveLength(2))
    const after = within(screen.getByRole('region', { name: 'External references' }))
    expect(await after.findByText('Removed Printer offline.')).toBeInTheDocument()
    expect(after.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  it('refreshes only the references to systems the instance has (VEL-763)', async () => {
    refsApi([externalRef('ref-1'), externalRef('ref-2', { provider: 'example_desk', providerDisplayName: 'Example Desk', displayName: 'Printer offline' })])
    renderAppWithRail(fakeSessionSource({ session }), '/w/alpha/projects/w-1', undefined, fakeSectionsSource({ rail: { ...widgetRail, externalRefProviders: ['example_desk'] } }))

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    const itemOf = async (name: string) => within((await panel.findByText(name)).closest('li') as HTMLElement)
    expect((await itemOf('Printer offline')).getByRole('button', { name: /refresh/iu })).toBeInTheDocument()
    expect((await itemOf('Acme Hosting')).queryByRole('button', { name: /refresh/iu })).toBeNull()
  })

  it('adds a reference with the record’s revision, then reads the record again', async () => {
    const api = refsApi([])
    api.on('POST', refsPath, () => Response.json({ ref: externalRef('ref-9', { objectType: 'deal', label: 'Kelpie deal', displayName: 'Renewal' }), revision: 4 }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
    await user.click(form.getByRole('button', { name: 'Paste an id or address instead' }))
    expect(form.getByRole('button', { name: 'Add reference' })).toBeDisabled()
    await user.selectOptions(form.getByRole('combobox', { name: 'Kind' }), 'Kelpie deal')
    await user.type(form.getByRole('textbox', { name: 'Id or address in Kelpie' }), ' del_1 ')
    await user.click(form.getByRole('button', { name: 'Add reference' }))

    expect(await screen.findByText('Added the reference.')).toBeInTheDocument()
    expect(form.getByRole('textbox', { name: 'Id or address in Kelpie' })).toHaveValue('')
    const [sent] = api.sent('POST', refsPath)
    expect(sent?.body).toEqual({ provider: 'kelpie', objectType: 'deal', address: 'del_1' })
    expect(sent?.headers['if-match']).toBe('"3"')
    expect(api.sent('GET', '/v1/workspaces/alpha/records/w-1').length).toBeGreaterThan(1)
  })

  it('shows the outside system’s own message when it cannot answer', async () => {
    const api = refsApi([])
    api.on('POST', refsPath, () =>
      Response.json({ error: 'external_unavailable', reason: 'rate_limited', message: 'Kelpie is limiting requests. Try again in a minute.' }, { status: 424 }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
    await user.click(form.getByRole('button', { name: 'Paste an id or address instead' }))
    await user.type(form.getByRole('textbox', { name: 'Id or address in Kelpie' }), 'com_1')
    await user.click(form.getByRole('button', { name: 'Add reference' }))

    expect(await screen.findByText(/did not answer, so nothing changed.*Kelpie is limiting requests/u)).toBeInTheDocument()
    // A refused add keeps what was typed, so it can be tried again.
    expect(form.getByRole('textbox', { name: 'Id or address in Kelpie' })).toHaveValue('com_1')
  })

  it('refreshes a reference without reading the record again, and removes one with the record’s revision', async () => {
    const api = refsApi([externalRef('ref-1')])
    api.on('POST', `${refsPath}/ref-1/refresh`, () => Response.json({ ref: externalRef('ref-1', { displayName: 'Acme Cloud' }), result: 'refreshed' }))
    api.on('DELETE', `${refsPath}/ref-1`, () => Response.json({ ref: externalRef('ref-1'), revision: 4 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    const refreshButton = await panel.findByRole('button', { name: 'Refresh' })
    const recordReads = api.sent('GET', '/v1/workspaces/alpha/records/w-1').length
    const refsReads = api.sent('GET', refsPath).length
    await user.click(refreshButton)
    expect(await screen.findByText('Checked Acme Hosting again.')).toBeInTheDocument()
    // A refresh makes no revision: the references are read again, the record is not.
    await waitFor(() => expect(api.sent('GET', refsPath).length).toBeGreaterThan(refsReads))
    expect(api.sent('GET', '/v1/workspaces/alpha/records/w-1')).toHaveLength(recordReads)

    await user.click(panel.getByRole('button', { name: 'Remove' }))
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('Removed Acme Hosting.')).toBeInTheDocument()
    expect(api.sent('DELETE', `${refsPath}/ref-1`)[0]?.headers['if-match']).toBe('"3"')
  })

  it('says when a refresh finds the item gone, and shows when the snapshot was read', async () => {
    const api = refsApi([externalRef('ref-1')])
    api.on('POST', `${refsPath}/ref-1/refresh`, () => Response.json({ ref: externalRef('ref-1', { goneAt: '2026-11-22T00:00:00.000Z' }), result: 'gone' }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    expect(await panel.findByText(/^Snapshot from /u)).toBeInTheDocument()
    await user.click(await panel.findByRole('button', { name: 'Refresh' }))

    expect(await screen.findByText('Kelpie no longer has Acme Hosting. The reference stays, marked gone.')).toBeInTheDocument()
    expect(screen.queryByText('Checked Acme Hosting again.')).toBeNull()
  })

  it('gives a viewer the references but no controls', async () => {
    refsApi([externalRef('ref-1')])
    const viewer: Session = { ...session, workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'viewer' }] }
    renderApp(fakeSessionSource({ session: viewer }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    expect(await panel.findByText('Acme Hosting')).toBeInTheDocument()
    // A viewer may read the people at a company, so "Show contacts" is the one button left.
    expect(panel.getAllByRole('button').map((button) => button.textContent)).toEqual(['Show contacts'])
    expect(screen.queryByRole('form', { name: 'Add an external reference' })).toBeNull()
  })

  it('lists the people at a Kelpie company when a person opens them, and drops them when the list closes', async () => {
    const api = refsApi([externalRef('ref-1')])
    api.on('GET', `${refsPath}/ref-1/contacts`, () =>
      Response.json({
        contacts: [{ externalId: 'per_1', name: 'Dana Smith', email: 'dana@acme.example', titles: ['CTO', 'Board observer'], url: 'https://au.kelpiecrm.com/people/per_1' }],
        truncated: false,
      }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    await user.click(await panel.findByRole('button', { name: 'Show contacts' }))

    expect(await panel.findByText('Dana Smith')).toBeInTheDocument()
    expect(panel.getByText('CTO · Board observer')).toBeInTheDocument()
    expect(panel.getByText('dana@acme.example')).toBeInTheDocument()
    expect(panel.getByText('Read live from Kelpie. Lumen does not keep these people.')).toBeInTheDocument()
    expect(panel.getAllByRole('link', { name: 'Open in Kelpie' }).map((link) => link.getAttribute('href'))).toContain('https://au.kelpiecrm.com/people/per_1')

    await user.click(panel.getByRole('button', { name: 'Hide contacts' }))

    expect(panel.queryByText('Dana Smith')).toBeNull()
    expect(panel.getByRole('button', { name: 'Show contacts' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('says contacts cannot be shown when Kelpie cannot answer, and the references still load', async () => {
    const api = refsApi([externalRef('ref-1')])
    api.on('GET', `${refsPath}/ref-1/contacts`, () => Response.json({ error: 'external_unavailable', reason: 'timed_out', message: 'Kelpie did not answer in time.' }, { status: 424 }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    expect(await panel.findByText('Acme Hosting')).toBeInTheDocument()

    await user.click(panel.getByRole('button', { name: 'Show contacts' }))

    expect(await panel.findByText('Contacts can’t be shown right now. Kelpie did not answer in time.')).toBeInTheDocument()
    expect(panel.getByText('Acme Hosting')).toBeInTheDocument()
  })

  it('offers contacts only for a kind that has them, and not for an item that is gone', async () => {
    refsApi([
      externalRef('ref-1'),
      externalRef('ref-2', { displayName: 'Old host', goneAt: '2026-11-21T00:00:00.000Z' }),
      externalRef('ref-3', { objectType: 'deal', label: 'Kelpie deal', displayName: 'Renewal' }),
    ])
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const panel = within(await screen.findByRole('region', { name: 'External references' }))
    await panel.findByText('Acme Hosting')

    expect(panel.getAllByRole('button', { name: 'Show contacts' })).toHaveLength(1)
    expect(within(panel.getByText('Old host').closest('li') as HTMLElement).queryByRole('button', { name: 'Show contacts' })).toBeNull()
    expect(within(panel.getByText('Renewal').closest('li') as HTMLElement).queryByRole('button', { name: 'Show contacts' })).toBeNull()
  })

  describe('finding an item by name (VEL-558)', () => {
    const searchPath = `${refsPath}/search`

    function searchItem(externalId: string, overrides: Record<string, unknown> = {}) {
      return { externalId, displayName: 'Acme Hosting', description: 'acme.example', detail: 'Our hosting provider', alreadyLinked: false, ...overrides }
    }

    function searchApi(items: readonly unknown[], createUrl: string | null = 'https://au.kelpiecrm.com/companies'): FakeApi {
      const api = refsApi([])
      api.on('GET', searchPath, () => Response.json({ items, createUrl }))
      api.on('POST', refsPath, () => Response.json({ ref: externalRef('ref-9'), revision: 4 }, { status: 201 }))
      return api
    }

    it('searches after two characters, shows each result, and adds the one clicked with the record’s revision', async () => {
      const api = searchApi([searchItem('com_1'), searchItem('com_2', { displayName: 'Acme Holdings', description: null, detail: null })])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'a')
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(api.sent('GET', searchPath)).toHaveLength(0)

      await user.type(field, 'cme')
      const list = (await screen.findByRole('option', { name: /Acme Hosting/u })).closest('ul') as HTMLElement
      expect(list).toHaveAttribute('role', 'listbox')
      const options = within(list).getAllByRole('option')
      expect(options).toHaveLength(2)
      expect(within(options[0] as HTMLElement).getByText('acme.example')).toBeInTheDocument()
      expect(within(options[0] as HTMLElement).getByText('Our hosting provider')).toBeInTheDocument()
      const sentQuery = new URLSearchParams(api.sent('GET', searchPath).at(-1)?.query)
      expect(Object.fromEntries(sentQuery)).toEqual({ provider: 'kelpie', objectType: 'company', q: 'acme' })

      await user.click(screen.getByRole('option', { name: /Acme Holdings/u }))

      expect(await screen.findByText('Added the reference.')).toBeInTheDocument()
      const [sent] = api.sent('POST', refsPath)
      expect(sent?.body).toEqual({ provider: 'kelpie', objectType: 'company', address: 'com_2' })
      expect(sent?.headers['if-match']).toBe('"3"')
      expect(screen.getByRole('combobox', { name: 'Find in Kelpie: Company' })).toHaveValue('')
    })

    it('moves through the results with the arrow keys, picks with Enter, and never picks an item already linked', async () => {
      const api = searchApi([searchItem('com_1', { alreadyLinked: true }), searchItem('com_2', { displayName: 'Acme Holdings' })])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'acme')
      const linked = await screen.findByRole('option', { name: /Acme Hosting/u })
      expect(linked).toHaveAttribute('aria-disabled', 'true')
      expect(within(linked).getByText('Already linked')).toBeInTheDocument()

      await user.keyboard('{ArrowDown}')
      expect(field).toHaveAttribute('aria-activedescendant', linked.id)
      await user.keyboard('{Enter}')
      await user.click(linked)
      expect(api.sent('POST', refsPath)).toHaveLength(0)

      await user.keyboard('{ArrowDown}{Enter}')
      expect(await screen.findByText('Added the reference.')).toBeInTheDocument()
      expect(api.sent('POST', refsPath)[0]?.body).toEqual({ provider: 'kelpie', objectType: 'company', address: 'com_2' })
    })

    it('offers a link to create a missing item in the outside system when nothing matches', async () => {
      searchApi([])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      await user.type(await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' }), 'zzz')

      // The live region says it too, for screen readers.
      expect(await screen.findByText('Nothing in Kelpie matches.', { selector: 'p:not(.sr-only)' })).toBeInTheDocument()
      const create = screen.getByRole('link', { name: 'Create it in Kelpie' })
      expect(create).toHaveAttribute('href', 'https://au.kelpiecrm.com/companies')
      expect(create).toHaveAttribute('target', '_blank')
      expect(create).toHaveAttribute('rel', 'noopener noreferrer')
    })

    it('also offers the create link under results, but never one that is not http or https', async () => {
      searchApi([searchItem('com_1')], 'javascript:alert(1)')
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      await user.type(await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' }), 'acme')

      expect(await screen.findByRole('option', { name: /Acme Hosting/u })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'Create it in Kelpie' })).toBeNull()
      expect(document.body.innerHTML).not.toContain('javascript:')
    })

    it('shows the create link under results', async () => {
      searchApi([searchItem('com_1')])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      await user.type(await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' }), 'acme')

      expect(await screen.findByRole('option', { name: /Acme Hosting/u })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Create it in Kelpie' })).toHaveAttribute('href', 'https://au.kelpiecrm.com/companies')
    })

    it('shows the outside system’s own message when the search fails', async () => {
      const api = refsApi([])
      api.on('GET', searchPath, () => Response.json({ error: 'external_unavailable', reason: 'rate_limited', message: 'Kelpie searches from this workspace are limited for now.' }, { status: 424 }))
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      await user.type(await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' }), 'acme')

      expect(await screen.findByText('Could not search. Kelpie searches from this workspace are limited for now.', { selector: 'p:not(.sr-only)' })).toBeInTheDocument()
    })

    it('searches the kind chosen, and switches to pasting an id and back', async () => {
      const api = searchApi([])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
      await user.selectOptions(form.getByRole('combobox', { name: 'Kind' }), 'Kelpie deal')
      await user.type(form.getByRole('combobox', { name: 'Find in Kelpie: Deal' }), 'renewal')
      await waitFor(() => expect(new URLSearchParams(api.sent('GET', searchPath).at(-1)?.query).get('objectType')).toBe('deal'))

      await user.click(form.getByRole('button', { name: 'Paste an id or address instead' }))
      expect(form.queryByRole('combobox', { name: 'Find in Kelpie: Deal' })).toBeNull()
      expect(form.getByRole('textbox', { name: 'Id or address in Kelpie' })).toBeInTheDocument()

      await user.click(form.getByRole('button', { name: 'Find it by name in Kelpie instead' }))
      expect(form.getByRole('combobox', { name: 'Find in Kelpie: Deal' })).toBeInTheDocument()
    })

    it('keeps a half-typed address when switching to search and back', async () => {
      searchApi([])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
      await user.click(form.getByRole('button', { name: 'Paste an id or address instead' }))
      await user.type(form.getByRole('textbox', { name: 'Id or address in Kelpie' }), 'com_12')

      await user.click(form.getByRole('button', { name: 'Find it by name in Kelpie instead' }))
      expect(form.queryByRole('textbox', { name: 'Id or address in Kelpie' })).toBeNull()
      await user.click(form.getByRole('button', { name: 'Paste an id or address instead' }))

      expect(form.getByRole('textbox', { name: 'Id or address in Kelpie' })).toHaveValue('com_12')
    })

    it('names the kind without an article, so an Opportunity reads properly', async () => {
      searchApi([])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
      await user.selectOptions(form.getByRole('combobox', { name: 'Kind' }), 'Kelpie opportunity')

      expect(form.getByRole('combobox', { name: 'Find in Kelpie: Opportunity' })).toBeInTheDocument()
      expect(document.body.textContent).not.toContain('a opportunity')
    })

    it('never shows the answer from before a pick again: retyping the same query waits for a new search', async () => {
      const api = refsApi([])
      let added = false
      api.on('GET', searchPath, () => Response.json({ items: [searchItem('com_1', { alreadyLinked: added })], createUrl: null }))
      api.on('POST', refsPath, () => {
        added = true
        return Response.json({ ref: externalRef('ref-9'), revision: 4 }, { status: 201 })
      })
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'acme')
      await user.click(await screen.findByRole('option', { name: /Acme Hosting/u }))
      expect(await screen.findByText('Added the reference.')).toBeInTheDocument()
      // The field keeps focus through the add, so a keyboard user keeps their place.
      expect(field).toHaveFocus()
      const searches = api.sent('GET', searchPath).length

      await user.type(field, 'acme')
      expect(screen.queryByRole('option', { name: /Acme Hosting/u })).toBeNull()
      const again = await screen.findByRole('option', { name: /Acme Hosting/u })
      expect(again).toHaveAttribute('aria-disabled', 'true')
      expect(api.sent('GET', searchPath).length).toBeGreaterThan(searches)
    })

    it('keeps the field focused and read-only while a pick is added', async () => {
      const api = refsApi([])
      let finish: (response: Response) => void = () => undefined
      api.on('GET', searchPath, () => Response.json({ items: [searchItem('com_1')], createUrl: null }))
      api.on('POST', refsPath, () => new Promise<Response>((resolve) => (finish = resolve)))
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'acme')
      await user.click(await screen.findByRole('option', { name: /Acme Hosting/u }))

      await waitFor(() => expect(field).toHaveAttribute('readonly'))
      expect(field).not.toBeDisabled()
      expect(field).toHaveAttribute('aria-disabled', 'true')
      expect(field).toHaveFocus()
      await user.type(field, 'x')
      expect(field).toHaveValue('acme')

      finish(Response.json({ ref: externalRef('ref-9'), revision: 4 }, { status: 201 }))
      expect(await screen.findByText('Added the reference.')).toBeInTheDocument()
      expect(field).not.toHaveAttribute('readonly')
    })

    it('closes the list with Escape, then clears the text with a second Escape', async () => {
      searchApi([searchItem('com_1')])
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'acme')
      expect(await screen.findByRole('option', { name: /Acme Hosting/u })).toBeInTheDocument()

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('option', { name: /Acme Hosting/u })).toBeNull()
      expect(field).toHaveAttribute('aria-expanded', 'false')
      expect(field).toHaveValue('acme')

      await user.keyboard('{Escape}')
      expect(field).toHaveValue('')
    })

    it('never lets a slow answer to an older query replace the answer to a newer one', async () => {
      const api = refsApi([])
      api.on('GET', searchPath, async (request) => {
        const query = new URLSearchParams(request.query).get('q')

        if (query === 'acme') {
          await new Promise((resolve) => setTimeout(resolve, 600))
          return Response.json({ items: [searchItem('com_old', { displayName: 'Older answer' })], createUrl: null })
        }

        return Response.json({ items: [searchItem('com_new', { displayName: 'Newer answer' })], createUrl: null })
      })
      const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const field = await screen.findByRole('combobox', { name: 'Find in Kelpie: Company' })
      await user.type(field, 'acme')
      await waitFor(() => expect(api.sent('GET', searchPath)).toHaveLength(1))
      await user.type(field, 'x')

      expect(await screen.findByRole('option', { name: /Newer answer/u })).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(screen.queryByRole('option', { name: /Older answer/u })).toBeNull()
      expect(screen.getByRole('option', { name: /Newer answer/u })).toBeInTheDocument()
    })

    it('keeps the paste form, with no toggle, for a provider that cannot search', async () => {
      const unsearchable = declared.map((entry) => ({ ...entry, searchable: false }))
      const api = widgetApi()
      api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout({ ...widgetType, type: { ...widgetType.type, externalRefs: unsearchable } })))
      api.on('GET', refsPath, () => Response.json({ refs: [], declared: unsearchable }))
      renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

      const form = within(await screen.findByRole('form', { name: 'Add an external reference' }))
      expect(form.getByRole('textbox', { name: 'Id or address in Kelpie' })).toBeInTheDocument()
      expect(form.queryByRole('button', { name: 'Paste an id or address instead' })).toBeNull()
      expect(form.queryByRole('combobox', { name: /Find a/u })).toBeNull()
    })
  })

  it('lists each row’s references by name in the record list, marking one that is gone', async () => {
    const api = refsApi([])
    api.on('GET', '/v1/workspaces/alpha/records', () =>
      page([
        {
          ...widget(),
          externalRefs: [
            { provider: 'kelpie', objectType: 'company', displayName: 'Acme Hosting', gone: false },
            { provider: 'kelpie', objectType: 'deal', displayName: 'Old deal', gone: true },
          ],
        },
      ]),
    )
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    expect(await screen.findByRole('columnheader', { name: 'External references' })).toBeInTheDocument()
    const row = (await screen.findByText('Acme Hosting')).closest('tr') as HTMLElement
    expect(within(row).getByText('Old deal')).toBeInTheDocument()
    expect(within(row).getByText('Gone')).toBeInTheDocument()
  })

  it('lists a reference its type no longer takes, and has no column when no row holds one (VEL-763)', async () => {
    const api = widgetApi()
    const list = (rows: readonly unknown[]) => api.on('GET', '/v1/workspaces/alpha/records', () => page([...rows]))
    list([widget(), { ...widget({ id: 'w-2', title: 'Second' }), externalRefs: [{ provider: 'old_desk', objectType: 'ticket', displayName: 'Printer offline', gone: false }] }])
    const first = renderApp(fakeSessionSource({ session }), '/w/alpha/projects')

    expect(await screen.findByRole('columnheader', { name: 'External references' })).toBeInTheDocument()
    expect(within((await screen.findByText('Second')).closest('tr') as HTMLElement).getByText('Printer offline')).toBeInTheDocument()
    first.unmount()

    list([widget()])
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects')
    expect(await screen.findByRole('columnheader', { name: 'Status' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'External references' })).toBeNull()
  })
})

describe('a type’s layout (VEL-649)', () => {
  const arranged = {
    sections: [
      { heading: 'Main', columns: [['body', 'links', 'attachments', 'history'], ['status', 'owner', 'field:colour', 'tags']], widths: [2, 1] },
      { columns: [['reviewBy', 'classification', 'field:code', 'field:notes', 'field:due', 'field:urgent', 'field:aliases', 'field:links', 'updated']] },
    ],
  }
  const arrangedType = { ...widgetType, type: { ...widgetType.type, layout: arranged } }

  function arrangedApi(): FakeApi {
    const api = widgetApi()
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(withDefaultLayout(arrangedType)))
    return api
  }

  /**
   * The grid of the section named "Main": its columns' shares go in a custom
   * property, and the other section, with equal widths, keeps the fixed
   * classes and no property.
   */
  function expectMainWidths(): void {
    const main = screen.getByRole('region', { name: 'Main' })
    const grid = main.querySelector(':scope > .grid')

    if (!(grid instanceof HTMLElement)) {
      throw new Error('expected the Main section to hold a grid')
    }

    expect(grid).toHaveClass('md:grid-cols-(--layout-columns)')
    expect(grid.style.getPropertyValue('--layout-columns')).toBe('minmax(0, 2fr) minmax(0, 1fr)')

    const others = [...document.querySelectorAll<HTMLElement>('section > .grid')].filter((other) => other !== grid)
    expect(others.length).toBeGreaterThan(0)
    for (const other of others) {
      expect(other).not.toHaveClass('md:grid-cols-(--layout-columns)')
      expect(other.style.getPropertyValue('--layout-columns')).toBe('')
    }
  }

  /** True when `first` comes before `second` in the document. */
  function comesBefore(first: Element, second: Element): boolean {
    return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  }

  it('places the record page’s items by sections, headings and columns', async () => {
    arrangedApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    const heading = await screen.findByRole('heading', { name: 'Main', level: 2 })
    const body = screen.getByRole('region', { name: 'Body' })
    const first = screen.getByRole('region', { name: 'Fields' })
    const second = screen.getByRole('region', { name: 'Fields, part 2' })

    // A section with a heading is named by it, and its panels' headings sit one level below.
    const main = within(screen.getByRole('region', { name: 'Main' }))
    expect(main.getByRole('heading', { name: 'Links', level: 3 })).toBeInTheDocument()
    expect(main.getByRole('heading', { name: 'History', level: 3 })).toBeInTheDocument()

    expect(comesBefore(heading, body)).toBe(true)
    expect(comesBefore(body, first)).toBe(true)
    expect(comesBefore(first, second)).toBe(true)
    expect(within(first).getAllByRole('term').map((term) => term.textContent)).toEqual(['Status', 'Owner', 'Colour', 'Tags'])
    expect(within(second).getAllByRole('term').map((term) => term.textContent)).toEqual(['Review by', 'Classification', 'Code', 'Notes', 'Due', 'Urgent', 'Aliases', 'Links', 'Updated'])
    expect(comesBefore(body, screen.getByRole('region', { name: 'Links' }))).toBe(true)
    expect(comesBefore(screen.getByRole('region', { name: 'History' }), first)).toBe(true)
    expectMainWidths()
  })

  it('keeps panel headings at level 2 in the default layout, which has no section headings', async () => {
    widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1')

    expect(await screen.findByRole('heading', { name: 'Links', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'History', level: 2 })).toBeInTheDocument()
  })

  it('pins the default form order: title, status, owner, tags, review by, classification, fields, body', async () => {
    widgetApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    const inOrder = [
      await screen.findByRole('textbox', { name: 'Title' }),
      screen.getByRole('combobox', { name: 'Status' }),
      screen.getByRole('combobox', { name: 'Owner' }),
      screen.getByRole('combobox', { name: 'Tags' }),
      screen.getByLabelText(/^Review by/u),
      screen.getByRole('combobox', { name: 'Classification' }),
      screen.getByRole('combobox', { name: 'Colour' }),
      screen.getByRole('checkbox', { name: /Urgent/u }),
      screen.getByRole('textbox', { name: 'Body' }),
    ]

    inOrder.slice(1).forEach((later, index) => {
      const earlier = inOrder[index]

      expect(earlier !== undefined && comesBefore(earlier, later), later.getAttribute('aria-label') ?? later.textContent ?? '').toBe(true)
    })
  })

  it('places the form’s inputs by the same layout, and still saves', async () => {
    const api = arrangedApi()
    api.on('PATCH', '/v1/workspaces/alpha/records/w-1', () => Response.json({ record: widget({ revision: 4 }) }))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/projects/w-1/edit')

    const title = await screen.findByRole('textbox', { name: 'Title' })
    const heading = screen.getByRole('heading', { name: 'Main', level: 2 })
    const body = screen.getByRole('textbox', { name: 'Body' })
    const status = screen.getByRole('combobox', { name: 'Status' })
    const colour = screen.getByRole('combobox', { name: 'Colour' })
    const tags = screen.getByRole('combobox', { name: 'Tags' })
    const reviewBy = screen.getByLabelText('Review by (optional)')

    for (const [earlier, later] of [
      [title, heading],
      [heading, body],
      [body, status],
      [status, colour],
      [colour, tags],
      [tags, reviewBy],
    ] as const) {
      expect(comesBefore(earlier, later)).toBe(true)
    }

    expectMainWidths()

    await user.selectOptions(status, 'closed')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')).toHaveLength(1))
    expect(api.sent('PATCH', '/v1/workspaces/alpha/records/w-1')[0]?.body).toMatchObject({ title: 'First widget', status: 'closed', fields: { colour: 'sea_green', urgent: true } })
  })
})
