import { act, screen, waitFor, within } from '@testing-library/react'
import { lazy, memo, useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ServedSections } from '../api/sectionsApi.ts'
import type { Session } from '../session/session.ts'
import { BookingsScreen } from '../testing/BookingsScreen.tsx'
import { testBrand } from '../testing/brand.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import type { FakeApi } from '../testing/fakeApi.ts'
import { FIXTURE_PANEL_KEY, FIXTURE_SCREEN_KEY } from '../testing/fixtureKeys.ts'
import { defaultItems } from '../testing/recordTypes.ts'
import { RecordBookingsPanel } from '../testing/RecordBookingsPanel.tsx'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import type { RenderedApp } from '../testing/renderApp.tsx'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'
import type { InstanceComponents, PanelProps, ScreenProps } from './componentTypes.ts'
import { parseInstanceComponents } from './instanceComponents.ts'
import { ScreenHeading } from './ScreenHeading.tsx'

/**
 * An instance's own screens and panels through the real routes (ADR-0034),
 * with the fixture instance's screen and panel.
 */

const rail: ServedSections = {
  ...testRail,
  sections: [{ slug: 'desk', label: 'Desk', icon: 'list-checks', shows: { kind: 'screen', screen: FIXTURE_SCREEN_KEY } }, ...testRail.sections],
  panels: [FIXTURE_PANEL_KEY],
}

const fixtureComponents: InstanceComponents = { screens: { [FIXTURE_SCREEN_KEY]: BookingsScreen }, panels: { [FIXTURE_PANEL_KEY]: RecordBookingsPanel } }

const session: Session = {
  account: { name: 'Editor Person', email: 'editor@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

const describedProject = {
  name: 'project',
  statuses: ['active'],
  reviewIntervalMonths: 12,
  reviewIntervalField: null,
  hasClassification: false,
  fixedClassification: null,
  ownerRequired: false,
  links: [],
  sortableDateFields: [],
  defaultSort: 'updated',
  listColumns: [],
  hiddenStatuses: [],
  editorOnlyStatuses: [],
  bodyRequired: false,
  acceptsAttachments: true,
  externalRefs: [],
  fieldsSchema: { type: 'object', properties: { colour: { type: 'string', title: 'Colour' } }, additionalProperties: false },
}

/** The default items, then the instance's panel under a heading of its own. */
const projectType = {
  type: { ...describedProject, layout: { sections: [{ columns: [defaultItems(describedProject)] }, { heading: 'Places', columns: [[`panel:${FIXTURE_PANEL_KEY}`]] }] } },
  classifications: ['none', 'internal'],
}

function project(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: 'ws-1',
    type: 'project',
    title: `Project ${id}`,
    slug: id,
    status: 'active',
    ownerId: null,
    body: '',
    fields: { colour: 'red' },
    classification: null,
    reviewBy: null,
    revision: 3,
    archivedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    tags: [],
    ...overrides,
  }
}

const booking = { id: 'b-1', label: 'Hall', places: 4, record_id: 'p-1' }

function api(): FakeApi {
  const handlers = ['alpha', 'beta'].flatMap((slug) => {
    const bookings = `/v1/ext/bookings/workspaces/${slug}/bookings`
    const one = slug === 'alpha' ? booking : { ...booking, label: 'Beta hall' }
    const records = ['p-1', 'p-2'].flatMap((id) => {
      const record = `GET /v1/workspaces/${slug}/records/${id}`

      return [
        [record, () => Response.json({ record: project(id) })],
        [`${record}/links`, () => Response.json({ outgoing: [], incoming: [], truncated: false })],
        [`${record}/revisions`, () => Response.json({ revisions: [], nextCursor: null, hidden: 0 })],
        [`${record}/link-changes`, () => Response.json({ changes: [], nextCursor: null })],
        [`${record}/attachments`, () => Response.json({ attachments: [], truncated: false, maxBytes: 1000 })],
      ] as const
    })

    return [
      [`GET ${bookings}`, () => Response.json({ bookings: [one], total: 1 })],
      [`GET ${bookings}/b-1`, () => Response.json(one)],
      [`POST ${bookings}`, () => Response.json({ ...booking, id: 'b 2', label: 'Annex' })],
      [`GET ${bookings}/b%202`, () => Response.json({ ...booking, id: 'b 2', label: 'Annex' })],
      [`GET /v1/workspaces/${slug}/owner-candidates`, () => Response.json({ candidates: [] })],
      [`GET /v1/workspaces/${slug}/tags`, () => Response.json({ tags: [] })],
      ...records,
    ] as const
  })

  return stubApi({ ...Object.fromEntries(handlers), 'GET /v1/record-types/project': () => Response.json(projectType) })
}

function render(path: string, components: Partial<InstanceComponents> = {}, served: ServedSections = rail): RenderedApp {
  return renderApp(fakeSessionSource({ session }), path, undefined, fakeSectionsSource({ rail: served }), testBrand, { ...fixtureComponents, ...components })
}

const withScreen = (component: ComponentType<ScreenProps>): Partial<InstanceComponents> => ({ screens: { [FIXTURE_SCREEN_KEY]: component } })
const withPanel = (component: ComponentType<PanelProps>): Partial<InstanceComponents> => ({ panels: { [FIXTURE_PANEL_KEY]: component } })

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  consoleError.mockRestore()
})

describe('parseInstanceComponents', () => {
  it('accepts functions, and what memo and lazy make', () => {
    const screens = { plain: BookingsScreen, 'memo-2': memo(BookingsScreen), lazy: lazy(() => Promise.resolve({ default: BookingsScreen })) }

    expect(parseInstanceComponents({ screens })).toEqual({ screens, panels: {} })
    expect(parseInstanceComponents({})).toEqual({ screens: {}, panels: {} })
  })

  it('refuses each badly formed key and each value that is not a component, all at once and named', () => {
    const screens: Record<string, unknown> = { Rota: BookingsScreen, rota: <p>An element</p> }
    const panels: Record<string, unknown> = { 'on call': RecordBookingsPanel, missing: undefined }

    // @ts-expect-error neither map holds only components
    expect(() => parseInstanceComponents({ screens, panels })).toThrow(
      'The instance\'s components are invalid: screens has the key "Rota", which must be lower-case letters, digits and single hyphens; screens "rota" is not a component; ' +
        'panels has the key "on call", which must be lower-case letters, digits and single hyphens; panels "missing" is not a component.',
    )
  })

  it('refuses a list, whose keys are only positions', () => {
    // @ts-expect-error a list is not a map
    expect(() => parseInstanceComponents({ screens: [BookingsScreen] })).toThrow('screens must be an object')
  })
})

describe('a screen or panel with no component', () => {
  it('fails at sign-in on any page, naming each key and which it is, and logs it', async () => {
    api()
    const served = { ...rail, panels: ['constructor', FIXTURE_PANEL_KEY] }
    render('/w/alpha/settings', { screens: {} }, served)

    expect(await screen.findByRole('heading', { level: 1, name: `${testBrand.name} could not load its sections` })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('This app has no component for the screen "bookings", the panel "constructor". Pass each one to mountLumen.')
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('the screen "bookings", the panel "constructor"'))
  })

  it('shows in place of a panel that a newer server placed after the page loaded', async () => {
    api()
    render('/w/alpha/projects/p-1', { panels: {} }, { ...rail, panels: [] })

    expect(await screen.findByRole('alert')).toHaveTextContent(`The panel "${FIXTURE_PANEL_KEY}" stopped working.`)
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument()
  })
})

describe('an instance’s own screen', () => {
  it('shows in the shell, and opens one item at its own address with focus on the heading', async () => {
    api()
    const { user, router } = render('/w/alpha/desk')

    expect(await screen.findByRole('heading', { level: 1, name: 'Bookings in Alpha' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Main menu' })).getByRole('link', { name: 'Desk' })).toHaveAttribute('aria-current', 'page')

    await user.click(await screen.findByRole('link', { name: 'Hall' }))

    expect(router.state.location.pathname).toBe('/w/alpha/desk/b-1')
    expect(await screen.findByText('Places: 4')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Hall' })).toHaveFocus()
  })

  it('opens from its address, with the segments decoded', async () => {
    api()
    render('/w/alpha/desk/b%202')

    expect(await screen.findByRole('heading', { level: 1, name: 'Annex' })).toBeInTheDocument()
  })

  it('is given every address under its section, those of the record screens included', async () => {
    api()
    const Address = ({ path, search, basePath }: ScreenProps) => <h1>{JSON.stringify([path, search.get('q'), basePath])}</h1>

    for (const [address, path] of [
      ['new', ['new']],
      ['x/edit', ['x', 'edit']],
      ['x/coverage', ['x', 'coverage']],
      ['a/b/c/d', ['a', 'b', 'c', 'd']],
    ] as const) {
      const { unmount } = render(`/w/alpha/desk/${address}?q=1`, withScreen(Address))

      expect((await screen.findByRole('heading', { level: 1 })).textContent, address).toContain(JSON.stringify(path))
      unmount()
    }
  })

  it('leaves an unknown address in another section not found, and the screen’s own in a workspace the person is not in', async () => {
    api()

    for (const address of ['/w/alpha/projects/p-1/other', '/w/alpha/settings/a/b/c', '/w/gamma/desk', '/w/gamma/desk/b-1']) {
      const { unmount } = render(address)

      expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' }), address).toBeInTheDocument()
      unmount()
    }
  })

  it('may be where a person lands', async () => {
    api()
    const { router } = render('/', {}, { ...rail, landingSection: 'desk' })

    expect(await screen.findByRole('heading', { level: 1, name: 'Bookings in Alpha' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/desk')
  })

  it('adds an item and goes to it, and shows the extension’s own message for a refusal', async () => {
    const fake = api()
    fake.on('POST', '/v1/ext/bookings/workspaces/alpha/bookings', () => refusal(409, 'label_taken'))
    const { user, router } = render('/w/alpha/desk')
    await user.type(await screen.findByRole('textbox', { name: 'Label' }), 'Annex')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Another booking has that label.')

    fake.on('POST', '/v1/ext/bookings/workspaces/alpha/bookings', () => Response.json({ ...booking, id: 'b 2', label: 'Annex' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Annex' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/desk/b%202')
  })

  it('gives a viewer their role, so the screen offers no change', async () => {
    api()
    render('/w/beta/desk')

    expect(await screen.findByRole('link', { name: 'Beta hall' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument()
  })

  it.each([
    [() => refusal(401, 'unauthenticated'), 'Your session has ended.'],
    [() => refusal(422, 'invalid_input'), 'Something entered was not accepted.'],
    [() => new Response('', { status: 500 }), 'the server answered 500'],
    [() => Response.json({ rows: [] }), 'returned an unexpected body'],
  ])('says why a read did not work', async (answer, message) => {
    api().on('GET', '/v1/ext/bookings/workspaces/alpha/bookings', answer)
    render('/w/alpha/desk')

    expect(await screen.findByText(new RegExp(message, 'u'))).toHaveTextContent('Could not load the bookings')
  })

  it('keeps its state as its own address changes, and none of it in another workspace', async () => {
    api()
    const Counter = ({ workspace, path }: ScreenProps) => {
      const [count, setCount] = useState(0)

      return (
        <>
          <ScreenHeading>
            {workspace.name} {path.join('/')}
          </ScreenHeading>
          <button type="button" onClick={() => setCount(count + 1)}>
            Count {count}
          </button>
        </>
      )
    }
    const { user, router } = render('/w/alpha/desk', withScreen(Counter))
    await user.click(await screen.findByRole('button', { name: 'Count 0' }))

    await act(() => router.navigate('/w/alpha/desk/x/edit'))
    expect(screen.getByRole('heading', { level: 1, name: 'Alpha x/edit' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Count 1' })).toBeInTheDocument()

    await act(() => router.navigate('/w/beta/desk/x/edit'))
    expect(screen.getByRole('heading', { level: 1, name: 'Beta x/edit' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Count 0' })).toBeInTheDocument()
  })

  it('that throws is named on the page and in the console, and works again on the next navigation', async () => {
    api()
    const problem = new Error('No such week')
    const Fragile = ({ path }: ScreenProps) => {
      if (path[0] === 'bad') {
        throw problem
      }

      return <ScreenHeading>Fine</ScreenHeading>
    }
    const { router } = render('/w/alpha/desk/bad', withScreen(Fragile))

    expect(await screen.findByRole('alert')).toHaveTextContent('The screen "bookings" stopped working.')
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Main menu' })).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith('The screen "bookings" failed.', problem, expect.any(String))

    await act(() => router.navigate('/w/alpha/desk'))
    expect(screen.getByRole('heading', { level: 1, name: 'Fine' })).toHaveFocus()

    // One that starts to fail on a navigation stays failed, and does not loop.
    await act(() => router.navigate('/w/alpha/desk/bad'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toHaveFocus()

    await act(() => router.navigate('/w/alpha/settings'))
    await act(() => router.navigate('/w/alpha/desk'))
    expect(screen.getByRole('heading', { level: 1, name: 'Fine' })).toBeInTheDocument()
  })

  it('loads when it is lazy, with a heading in place that hands its focus on', async () => {
    api()
    let arrive: (module: { default: ComponentType<ScreenProps> }) => void = () => undefined
    const Lazy = lazy(() => new Promise<{ default: ComponentType<ScreenProps> }>((resolve) => (arrive = resolve)))
    const { router } = render('/w/alpha/settings', withScreen(Lazy))
    await screen.findByRole('heading', { level: 1, name: 'Settings for Alpha' })

    await act(() => router.navigate('/w/alpha/desk'))
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toHaveFocus()

    await act(async () => arrive({ default: BookingsScreen }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Bookings in Alpha' })).toHaveFocus()
  })

  it('whose import is rejected is named, and the shell still works', async () => {
    api()
    render('/w/alpha/desk', withScreen(lazy(() => Promise.reject(new Error('Failed to fetch')))))

    expect(await screen.findByRole('alert')).toHaveTextContent('The screen "bookings" stopped working. Reload the page.')
    expect(screen.getByRole('navigation', { name: 'Main menu' })).toBeInTheDocument()
  })
})

describe('an instance’s own panel', () => {
  it('shows on the record page where the layout places it, at the heading level its place gives it', async () => {
    api()
    render('/w/alpha/projects/p-1')

    expect(await screen.findByRole('heading', { level: 2, name: 'Places' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Bookings' })).toBeInTheDocument()
    expect(await within(screen.getByRole('region', { name: 'Bookings' })).findByText('Hall')).toBeInTheDocument()
  })

  it('gets a narrow copy of the record, and the same objects and function until it changes', async () => {
    const fake = api()
    const seen: PanelProps[] = []
    const Spy = (props: PanelProps) => {
      const { workspace, record, reloadRecord } = props
      useEffect(() => {
        seen.push({ workspace, record, reloadRecord })
      }, [workspace, record, reloadRecord])

      return (
        <button type="button" onClick={reloadRecord}>
          Reload revision {record.revision}
        </button>
      )
    }
    const { user } = render('/w/alpha/projects/p-1', withPanel(Spy))
    await screen.findByRole('button', { name: 'Reload revision 3' })
    // Each panel of core's own that loads draws the page again.
    await waitFor(() => expect(fake.sent('GET', '/v1/workspaces/alpha/records/p-1/attachments').length).toBeGreaterThan(0))

    expect(seen.at(-1)).toEqual({
      workspace: { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
      record: { id: 'p-1', type: 'project', title: 'Project p-1', status: 'active', archived: false, revision: 3, fields: { colour: 'red' } },
      reloadRecord: expect.any(Function),
    })
    // StrictMode runs an effect twice on mount, with the same values.
    expect(new Set(seen.map(({ record }) => record)).size).toBe(1)
    expect(new Set(seen.map(({ reloadRecord }) => reloadRecord)).size).toBe(1)

    // The answer is the same, in new objects.
    const reads = fake.sent('GET', '/v1/workspaces/alpha/records/p-1').length
    await user.click(screen.getByRole('button', { name: 'Reload revision 3' }))
    await waitFor(() => expect(fake.sent('GET', '/v1/workspaces/alpha/records/p-1').length).toBeGreaterThan(reads))
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(new Set(seen.map(({ record }) => record)).size).toBe(1)

    fake.on('GET', '/v1/workspaces/alpha/records/p-1', () => Response.json({ record: project('p-1', { revision: 4, archivedAt: '2026-12-01T00:00:00.000Z' }) }))
    await user.click(screen.getByRole('button', { name: 'Reload revision 3' }))

    expect(await screen.findByRole('button', { name: 'Reload revision 4' })).toBeInTheDocument()
    expect(seen.at(-1)?.record.archived).toBe(true)
  })

  it('changes something for the record through the extension', async () => {
    const fake = api()
    const { user } = render('/w/alpha/projects/p-1')
    await user.click(await screen.findByRole('button', { name: 'Book for Project p-1' }))

    await waitFor(() => expect(fake.sent('POST', '/v1/ext/bookings/workspaces/alpha/bookings').map(({ body }) => body)).toEqual([{ label: 'Project p-1', places: 1, record_id: 'p-1' }]))
  })

  it('offers a viewer no change', async () => {
    api()
    render('/w/beta/projects/p-1')

    expect(await screen.findByText('Beta hall')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Book for/u })).not.toBeInTheDocument()
  })

  it('keeps nothing from one record or workspace to the next', async () => {
    api()
    const Counter = ({ workspace, record }: PanelProps) => {
      const [count, setCount] = useState(0)

      return (
        <button type="button" onClick={() => setCount(count + 1)}>
          {workspace.slug} {record.id} {count}
        </button>
      )
    }
    const { user, router } = render('/w/alpha/projects/p-1', withPanel(Counter))
    await user.click(await screen.findByRole('button', { name: 'alpha p-1 0' }))
    expect(screen.getByRole('button', { name: 'alpha p-1 1' })).toBeInTheDocument()

    await act(() => router.navigate('/w/alpha/projects/p-2'))
    expect(await screen.findByRole('button', { name: 'alpha p-2 0' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'alpha p-2 0' }))

    await act(() => router.navigate('/w/beta/projects/p-2'))
    expect(await screen.findByRole('button', { name: 'beta p-2 0' })).toBeInTheDocument()
  })

  it('that throws leaves the rest of the record page working, and is named', async () => {
    const fake = api()
    const problem = new Error('Bad colour')
    const Fragile = ({ record }: PanelProps) => {
      if (record.revision === 3) {
        throw problem
      }

      return <p>Fine</p>
    }
    const { router } = render('/w/alpha/projects/p-1', withPanel(Fragile))

    expect(await screen.findByRole('alert')).toHaveTextContent(`The panel "${FIXTURE_PANEL_KEY}" stopped working.`)
    expect(screen.getByRole('heading', { level: 1, name: 'Project p-1' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'History' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Edit' })).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith(`The panel "${FIXTURE_PANEL_KEY}" failed.`, problem, expect.any(String))

    fake.on('GET', '/v1/workspaces/alpha/records/p-1', () => Response.json({ record: project('p-1', { revision: 4 }) }))
    await act(() => router.navigate('/w/alpha/settings'))
    await act(() => router.navigate('/w/alpha/projects/p-1'))
    expect(await screen.findByText('Fine')).toBeInTheDocument()
  })

  it('whose import is rejected leaves the rest of the record page working', async () => {
    api()
    render('/w/alpha/projects/p-1', withPanel(lazy(() => Promise.reject(new Error('Failed to fetch')))))

    expect(await screen.findByRole('alert')).toHaveTextContent(`The panel "${FIXTURE_PANEL_KEY}" stopped working.`)
    expect(screen.getByRole('heading', { name: 'History' })).toBeInTheDocument()
  })

  it('is not on the form, and a section of panels alone shows no heading there', async () => {
    api()
    render('/w/alpha/projects/p-1/edit')

    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /Colour/u })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Places' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Bookings' })).not.toBeInTheDocument()
  })

  it('leaves the form’s buttons in their column when that section has no input', async () => {
    api().on('GET', '/v1/record-types/project', () => Response.json({ ...projectType, type: { ...projectType.type, layout: { ...projectType.type.layout, formActions: 'column' } } }))
    render('/w/alpha/projects/p-1/edit')

    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Places' })).not.toBeInTheDocument()
  })
})
