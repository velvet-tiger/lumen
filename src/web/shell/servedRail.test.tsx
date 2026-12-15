import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { brand } from '../../instance/brand.ts'
import { refusalMessage } from '../api/refusalMessages.ts'
import { SectionsRefusedError } from '../api/sectionsApi.ts'
import type { SectionsSource, ServedSections } from '../api/sectionsApi.ts'
import type { Session, SessionLookup, SessionSource } from '../session/session.ts'
import { stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { fakeSectionsSource } from '../testing/sections.ts'

/**
 * The shell follows the rail the server serves (VEL-586). The fixture rail
 * shares no slug with the adopter's rail except where a test says so, so a
 * screen cannot pass by naming one of the adopter's sections itself.
 */

const rail: ServedSections = {
  sections: [
    { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
    { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor', homeWorkspace: null } },
    { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'head-office' } },
    { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
    { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'find',
}

const railWithoutSearch: ServedSections = {
  ...rail,
  sections: rail.sections.filter((section) => !('shows' in section) || section.shows.kind !== 'search'),
  landingSection: 'admin',
}

// The same people's sections, with two of them in a group that opens to show them.
const groupedRail: ServedSections = {
  sections: [
    { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
    {
      slug: 'library',
      label: 'Library',
      sections: [
        { slug: 'suppliers', label: 'Suppliers', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor', homeWorkspace: null } },
        { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'head-office' } },
      ],
    },
    { slug: 'find', label: 'Find', icon: 'search', shows: { kind: 'search' } },
    { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'find',
}

const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
    { id: 'ws-2', slug: 'head-office', name: 'Head Office', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

function render(path: string, served: ServedSections = rail) {
  return renderApp(fakeSessionSource({ session }), path, undefined, fakeSectionsSource({ rail: served }))
}

beforeEach(() => {
  // Every screen's own reads are refused, so a test sees only what the rail decides.
  stubApi({})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the served rail', () => {
  it('lists the served sections in rail order in the top menu, without search or settings', async () => {
    render('/w/alpha/find')

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Guides', '/w/alpha/guides'],
      ['Suppliers', '/w/alpha/suppliers'],
      ['Staff', '/w/alpha/staff'],
    ])
  })

  it('pins the settings section to the sidebar, and gives the search section no link', async () => {
    render('/w/alpha/find')

    const sidebar = await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(within(sidebar).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Admin', '/w/alpha/admin']])
    expect(screen.queryByRole('link', { name: 'Find' })).not.toBeInTheDocument()
  })

  it('puts the search box and the account menu in the top bar, in that order', async () => {
    render('/w/alpha/guides')

    const bar = await screen.findByRole('banner')
    const box = within(bar).getByRole('combobox', { name: 'Search' })
    const account = within(bar).getByRole('button', { name: 'Account menu for Test Person' })

    expect(box.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Alpha sections' })).queryByRole('button', { name: /Account menu/u })).not.toBeInTheDocument()
  })

  it('opens the account menu below its trigger in the top bar', async () => {
    const { user } = render('/w/alpha/guides')

    await user.click(await within(await screen.findByRole('banner')).findByRole('button', { name: 'Account menu for Test Person' }))

    expect(await screen.findByRole('menu')).toHaveAttribute('data-side', 'bottom')
  })

  it('opens the served landing section from the root and from a workspace', async () => {
    const fromRoot = render('/')

    expect(await screen.findByRole('heading', { level: 1, name: 'Find' })).toBeInTheDocument()
    expect(fromRoot.router.state.location.pathname).toBe('/w/alpha/find')
    fromRoot.unmount()

    const fromWorkspace = render('/w/head-office')

    expect(await screen.findByRole('heading', { level: 1, name: 'Find' })).toBeInTheDocument()
    expect(fromWorkspace.router.state.location.pathname).toBe('/w/head-office/find')
  })

  it('shows workspace settings in the section whose kind is settings', async () => {
    render('/w/alpha/admin')

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings for Alpha' })).toBeInTheDocument()
  })

  it('sends a search from the search box to the served search section', async () => {
    const { user, router } = render('/w/alpha/admin')

    await screen.findByRole('navigation', { name: 'Alpha sections' })
    const [box] = screen.getAllByRole('combobox', { name: 'Search' })

    if (box === undefined) {
      throw new Error('The rail has no search box.')
    }

    await user.type(box, 'travel{Enter}')

    expect(router.state.location.pathname).toBe('/w/alpha/find')
    expect(router.state.location.search).toBe('?q=travel')
  })

  it('hides the search box when the instance has no search section', async () => {
    render('/w/alpha/admin', railWithoutSearch)

    await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(screen.queryByRole('combobox', { name: 'Search' })).not.toBeInTheDocument()
  })

  it('opens the section that lists Pages on the handbook tree', async () => {
    render('/w/alpha/guides')

    expect(await screen.findByRole('heading', { level: 1, name: 'Guides in Alpha' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Show as a list' })).toHaveAttribute('href', '/w/alpha/guides?view=list')
  })

  it('points a section with a home workspace to that workspace', async () => {
    render('/w/alpha/staff')

    expect(await screen.findByRole('heading', { level: 1, name: 'Staff in Alpha' })).toBeInTheDocument()
    expect(screen.getByText('Staff are kept in one place for every workspace, not in Alpha.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open Staff in Head Office' })).toHaveAttribute('href', '/w/head-office/staff')
  })

  it('answers not found for a section the rail does not serve', async () => {
    render('/w/alpha/handbook')

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })
})

describe('a group in the served rail', () => {
  it('shows a group as one top menu item that opens its first section', async () => {
    const { user, router } = render('/w/alpha/find', groupedRail)

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Guides', '/w/alpha/guides'],
      ['Library', '/w/alpha/suppliers'],
    ])

    await user.click(within(nav).getByRole('link', { name: 'Library' }))

    expect(router.state.location.pathname).toBe('/w/alpha/suppliers')
  })

  it('marks the group as the page on the section its link opens', async () => {
    render('/w/alpha/suppliers', groupedRail)

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Guides' })).not.toHaveAttribute('aria-current')
  })

  it('marks the group current, but not as the page, on its other sections', async () => {
    render('/w/alpha/staff', groupedRail)

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'true')
    expect(within(nav).getByRole('link', { name: 'Guides' })).not.toHaveAttribute('aria-current')
  })

  it.each([
    ['search', '/w/alpha/find'],
    ['settings', '/w/alpha/admin'],
  ])('marks no top menu item current on the %s section, and shows only settings in the sidebar', async (_kind, path) => {
    render(path, groupedRail)

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getAllByRole('link').filter((link) => link.hasAttribute('aria-current'))).toEqual([])
    expect(within(screen.getByRole('navigation', { name: 'Alpha sections' })).getAllByRole('link').map((link) => link.textContent)).toEqual(['Admin'])
  })

  it("lists the current group's sections in the sidebar, then settings, and marks the current one", async () => {
    render('/w/alpha/staff', groupedRail)

    const sidebar = await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(within(sidebar).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Suppliers', '/w/alpha/suppliers'],
      ['Staff', '/w/alpha/staff'],
      ['Admin', '/w/alpha/admin'],
    ])
    expect(within(sidebar).getByRole('link', { name: 'Staff' })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar).queryByRole('button', { name: 'Library' })).not.toBeInTheDocument()
  })

  it('shows only settings in the sidebar on a section outside any group', async () => {
    render('/w/alpha/find', groupedRail)

    const sidebar = await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(within(sidebar).getAllByRole('link').map((link) => link.textContent)).toEqual(['Admin'])
  })

  it('adds the page tree, under its own slug, to the sidebar of the section that lists Pages (VEL-715)', async () => {
    render('/w/alpha/guides', groupedRail)

    const sidebar = await screen.findByRole('navigation', { name: 'Alpha sections' })

    expect(within(sidebar).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/w/alpha/guides/new', '/w/alpha/guides?view=arrange', '/w/alpha/admin'])
  })
})

describe('a group in the navigation drawer', () => {
  async function openDrawer(user: ReturnType<typeof render>['user']): Promise<HTMLElement> {
    await user.click(await screen.findByRole('button', { name: 'Open navigation' }))

    return within(await screen.findByRole('dialog', { name: brand.name })).getByRole('navigation', { name: 'Alpha sections' })
  }

  it('lists every top menu item and then settings, with a group as one item whose sections stay hidden until it opens', async () => {
    const { user } = render('/w/alpha/find', groupedRail)

    const nav = await openDrawer(user)

    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Guides', 'Admin'])
    expect(within(nav).getByRole('button', { name: 'Library' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).queryByRole('link', { name: 'Find' })).not.toBeInTheDocument()
  })

  it('opens a group when the person opens it, and the page does not change', async () => {
    const { user, router } = render('/w/alpha/find', groupedRail)

    const nav = await openDrawer(user)
    const toggle = within(nav).getByRole('button', { name: 'Library' })
    await user.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Suppliers' })).toHaveAttribute('href', '/w/alpha/suppliers')
    expect(router.state.location.pathname).toBe('/w/alpha/find')
  })

  it('opens a group by itself when the page is one of its sections, and marks that link as the current page', async () => {
    const { user } = render('/w/alpha/suppliers', groupedRail)

    const nav = await openDrawer(user)

    expect(within(nav).getByRole('button', { name: 'Library' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Suppliers' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens a section in a group from its link, and closes', async () => {
    const { user, router } = render('/w/alpha/find', groupedRail)

    const nav = await openDrawer(user)
    await user.click(within(nav).getByRole('button', { name: 'Library' }))
    await user.click(within(nav).getByRole('link', { name: 'Suppliers' }))

    expect(router.state.location.pathname).toBe('/w/alpha/suppliers')
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('loading the rail', () => {
  it('shows a loading page until the sections arrive', async () => {
    const pending: SectionsSource = { getSections: () => new Promise<ServedSections>(() => undefined) }
    renderApp(fakeSessionSource({ session }), '/w/alpha/find', undefined, pending)

    expect(await screen.findByRole('status')).toHaveTextContent(`Loading ${brand.name}…`)
    expect(screen.queryByRole('navigation', { name: 'Alpha sections' })).not.toBeInTheDocument()
  })

  it('shows a failure with a retry, and loads the rail on retry', async () => {
    let failing = true
    const source: SectionsSource = {
      getSections: () => (failing ? Promise.reject(new Error('The sections could not be read.')) : Promise.resolve(rail)),
    }
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/find', undefined, source)

    expect(await screen.findByRole('heading', { level: 1, name: `${brand.name} could not load its sections` })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('The sections could not be read.')

    failing = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Find' })).toBeInTheDocument()
  })

  it('shows a refusal in words a person reads, with a way to sign out', async () => {
    const source: SectionsSource = { getSections: () => Promise.reject(new SectionsRefusedError(429, 'rate_limited')) }
    const sessionSource = fakeSessionSource({ session })
    const { user } = renderApp(sessionSource, '/w/alpha/find', undefined, source)

    expect(await screen.findByRole('alert')).toHaveTextContent(refusalMessage('rate_limited'))
    expect(screen.getByRole('alert')).not.toHaveTextContent('rate_limited')

    await user.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(sessionSource.signOut).toHaveBeenCalled()
    expect(await screen.findByRole('heading', { level: 1, name: 'You have signed out' })).toBeInTheDocument()
  })

  it('keeps the loading page while it reads the session again after a 401, then shows sign-in', async () => {
    let signedIn = true
    let answerRefresh: (lookup: SessionLookup) => void = () => undefined
    const sessionSource: SessionSource = {
      getSession: () =>
        signedIn
          ? Promise.resolve<SessionLookup>({ kind: 'signedIn', session })
          : new Promise<SessionLookup>((resolve) => {
              answerRefresh = resolve
            }),
      signIn: () => new Promise<void>(() => undefined),
      signOut: () => Promise.resolve(),
    }
    const source: SectionsSource = {
      getSections: () => {
        // The session ends on the server between the session read and the rail read.
        signedIn = false
        return Promise.reject(new SectionsRefusedError(401, 'unauthenticated'))
      },
    }
    renderApp(sessionSource, '/w/alpha/find', undefined, source)

    // While the session is read again: the loading page, not the failure page.
    await vi.waitFor(() => expect(signedIn).toBe(false))
    expect(await screen.findByRole('status')).toHaveTextContent(`Loading ${brand.name}…`)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: `${brand.name} could not load its sections` })).not.toBeInTheDocument()

    answerRefresh({ kind: 'signedOut' })

    expect(await screen.findByRole('heading', { level: 1, name: `Sign in to ${brand.name}` })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Alpha sections' })).not.toBeInTheDocument()
  })

  it('shows the failure page once, without reloading the rail, when a 401 comes with a live session', async () => {
    const getSections = vi.fn<SectionsSource['getSections']>(() => Promise.reject(new SectionsRefusedError(401, 'unauthenticated')))
    const sessionSource = fakeSessionSource({ session })
    renderApp(sessionSource, '/w/alpha/find', undefined, { getSections })

    expect(await screen.findByRole('heading', { level: 1, name: `${brand.name} could not load its sections` })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(refusalMessage('unauthenticated'))
    const calls = getSections.mock.calls.length
    // StrictMode mounts twice, so the first render reads the rail at most twice.
    expect(calls).toBeLessThanOrEqual(2)

    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(getSections).toHaveBeenCalledTimes(calls)
    expect(screen.getByRole('heading', { level: 1, name: `${brand.name} could not load its sections` })).toBeInTheDocument()
    expect(sessionSource.getSession.mock.calls.length).toBeLessThanOrEqual(4)
  })
})
