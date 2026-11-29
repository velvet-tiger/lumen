import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import type { FakeApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { formatCalendarDate } from './recordLabels.ts'

/**
 * The record screens with a type that exists only in this test. The
 * Projects section is pointed at it, so the screens can only be using what
 * the types API says: no code anywhere knows `test_widget`.
 */
vi.mock('./recordSections.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./recordSections.ts')>()

  return { ...actual, recordTypeForSection: (slug: string) => (slug === 'projects' ? 'test_widget' : slug === 'people' ? 'person' : null) }
})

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
    hasClassification: true,
    fixedClassification: null,
    ownerRequired: true,
    links: [],
    fieldsSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        colour: { type: 'string', enum: ['red', 'sea_green'], title: 'Colour' },
        code: { type: 'string', maxLength: 20 },
        notes: { type: 'string', maxLength: 500, title: 'Notes', 'x-lumen-multiline': true },
        due: { type: 'string', format: 'date', title: 'Due' },
        urgent: { type: 'boolean', title: 'Urgent' },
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
    ...overrides,
  }
}

function page(records: readonly unknown[], nextCursor: string | null = null) {
  return Response.json({ records, nextCursor })
}

function widgetApi(slug = 'alpha'): FakeApi {
  return stubApi({
    'GET /v1/record-types/test_widget': () => Response.json(widgetType),
    'GET /v1/owner-candidates': () => Response.json({ candidates }),
    [`GET /v1/workspaces/${slug}/records`]: () => page([widget()]),
    [`GET /v1/workspaces/${slug}/records/w-1`]: () => Response.json({ record: widget() }),
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The query of the last list request, as parameters. */
function lastListQuery(api: FakeApi, slug = 'alpha'): URLSearchParams {
  const requests = api.sent('GET', `/v1/workspaces/${slug}/records`)
  return new URLSearchParams(requests.at(-1)?.query ?? '')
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
    const filters = within(await screen.findByRole('form', { name: 'Filter and sort' }))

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
    const filters = within(await screen.findByRole('form', { name: 'Filter and sort' }))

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

describe('saved defaults the list can no longer use', () => {
  it('drops a status, owner or field filter the type or the person’s access no longer supports', async () => {
    window.localStorage.setItem(
      'lumen:record-list:test_widget',
      JSON.stringify({
        status: 'gone',
        ownerId: 'person-gone',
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

describe('the record detail', () => {
  it('shows the body as markdown, without raw HTML or unsafe links, the fields, and placeholders for links and history', async () => {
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

    expect(within(screen.getByRole('region', { name: 'Links' })).getByText('Links between records are not built yet.')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'History' })).getByText(/not built yet/u)).toBeInTheDocument()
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
        fields: { colour: 'red', notes: 'Line one', urgent: true, links: [{ label: 'Repo', url: 'https://example.com/repo' }] },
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
    api.on('GET', '/v1/record-types/test_widget', () => Response.json(odd))
    renderApp(fakeSessionSource({ session }), '/w/alpha/projects/new')

    expect(await screen.findByRole('alert')).toHaveTextContent('Lumen cannot show the field “Settings”')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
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

describe('a viewer', () => {
  it('sees no controls that change records', async () => {
    widgetApi('beta')
    renderApp(fakeSessionSource({ session }), '/w/beta/projects')

    expect(await screen.findByRole('link', { name: 'First widget' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'New' })).toBeNull()
  })

  it('sees a record without Edit, Archive or Restore, and cannot open the edit form', async () => {
    widgetApi('beta')
    const { router } = renderApp(fakeSessionSource({ session }), '/w/beta/projects/w-1')

    expect(await screen.findByRole('heading', { level: 1, name: 'First widget' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Archive|Restore/u })).toBeNull()

    await router.navigate('/w/beta/projects/w-1/edit')
    expect(await screen.findByText(/only its editors and owners can change them/u)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
})

describe('the people directory', () => {
  const companySession: Session = {
    ...session,
    workspaces: [...session.workspaces, { id: 'ws-c', slug: 'company', name: 'Company', role: 'editor' }],
  }

  const personType = {
    type: {
      name: 'person',
      statuses: ['active', 'left'],
      reviewIntervalMonths: 12,
      hasClassification: true,
      fixedClassification: 'personal_information',
      ownerRequired: false,
      links: [],
      fieldsSchema: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', title: 'Work email' },
          capabilities: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 }, title: 'Capabilities' },
          manager: { type: 'string', title: 'Manager', 'x-lumen-person': true },
        },
        required: ['email'],
        additionalProperties: false,
      },
    },
    classifications: ['none', 'internal', 'personal_information'],
  }

  const people = [
    { id: 'person-1', title: 'Alex Example', workspace: { id: 'ws-c', slug: 'company', name: 'Company' } },
    { id: 'person-2', title: 'Bea Manager', workspace: { id: 'ws-c', slug: 'company', name: 'Company' } },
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
      fields: { email: 'alex@example.com', capabilities: ['Postgres', 'On-call'], manager: 'person-2' },
      classification: 'personal_information',
      ...overrides,
    })
  }

  function peopleApi(): FakeApi {
    return stubApi({
      'GET /v1/record-types/person': () => Response.json(personType),
      'GET /v1/owner-candidates': () => Response.json({ candidates: people }),
      'GET /v1/workspaces/company/records/person-1': () => Response.json({ record: alex() }),
      'GET /v1/people/person-1': () =>
        Response.json({
          person: alex(),
          owned: [{ id: 'w-1', workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha' }, type: 'project', title: 'First project', status: 'active', reviewBy: '2027-01-15' }],
          ownedTruncated: false,
          hasAccount: true,
        }),
    })
  }

  it('points the People section of another workspace to Company, or says who can see it', async () => {
    stubApi({})
    renderApp(fakeSessionSource({ session: companySession }), '/w/alpha/people')
    expect(await screen.findByRole('link', { name: 'Open People in Company' })).toHaveAttribute('href', '/w/company/people')

    vi.unstubAllGlobals()
    stubApi({})
    renderApp(fakeSessionSource({ session }), '/w/alpha/people/person-1')
    expect(await screen.findAllByText(/You are not a member of that workspace/u)).not.toHaveLength(0)
  })

  it('shows a Person with their capabilities, manager, account and what they own', async () => {
    peopleApi()
    renderApp(fakeSessionSource({ session: companySession }), '/w/company/people/person-1')

    expect(await screen.findByRole('heading', { level: 1, name: 'Alex Example' })).toBeInTheDocument()
    const fields = within(screen.getByRole('region', { name: 'Fields' }))
    expect(fields.getByText('Postgres, On-call')).toBeInTheDocument()
    expect(fields.getByText('Bea Manager')).toBeInTheDocument()
    expect(fields.getByText('Personal information')).toBeInTheDocument()

    const owns = within(await screen.findByRole('region', { name: 'Owns' }))
    expect(await owns.findByRole('link', { name: 'First project' })).toHaveAttribute('href', '/w/alpha/projects/w-1')
    expect(owns.getByText('Project in Alpha')).toBeInTheDocument()
    expect(owns.getByText('Signs in to Lumen with this work email.')).toBeInTheDocument()
  })

  it('creates a Person with the fixed classification, a list of capabilities and a manager', async () => {
    const api = peopleApi()
    api.on('POST', '/v1/workspaces/company/records', () => Response.json({ record: alex() }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session: companySession }), '/w/company/people/new')

    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Alex Example')
    expect(screen.queryByRole('combobox', { name: 'Classification' })).toBeNull()
    expect(screen.getByText('Every record of this kind has this classification.')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Work email' }), 'alex@example.com')
    await user.click(screen.getByRole('button', { name: 'Add to capabilities' }))
    await user.type(screen.getByRole('textbox', { name: 'Capabilities 1' }), 'Postgres')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Manager (optional)' }), 'person-2')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.sent('POST', '/v1/workspaces/company/records')).toHaveLength(1))
    expect(api.sent('POST', '/v1/workspaces/company/records')[0]?.body).toMatchObject({
      type: 'person',
      title: 'Alex Example',
      classification: 'personal_information',
      fields: { email: 'alex@example.com', capabilities: ['Postgres'], manager: 'person-2' },
    })
  })
})
