import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { testBrand } from '../testing/brand.ts'
import { stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

// Deliberately not any instance's workspaces, so a test cannot pass by
// accident against real names.
const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

type User = ReturnType<typeof renderApp>['user']

async function openSwitcher(user: User, within_: HTMLElement = document.body): Promise<HTMLElement> {
  await user.click(await within(within_).findByRole('button', { name: /workspace/i }))

  return screen.findByRole('menu')
}

async function openAccountMenu(user: User): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Account menu for Test Person' }))

  return screen.findByRole('menu')
}

async function openDrawer(user: User): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Open navigation' }))

  return screen.findByRole('dialog', { name: testBrand.name })
}

/**
 * A stand-in for `window.matchMedia`, which jsdom lacks. Tests flip `matches`
 * and fire `change` the way a browser does when the window is resized.
 */
function stubMatchMedia(): { readonly widen: () => void } {
  const queryList = Object.assign(new EventTarget(), { matches: false, media: '(min-width: 48rem)' })
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => queryList),
  )

  return {
    widen: () => {
      queryList.matches = true
      queryList.dispatchEvent(Object.assign(new Event('change'), { matches: true }))
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the app shell', () => {
  it('opens the first workspace handbook from the root', async () => {
    const { router } = renderApp(fakeSessionSource({ session }), '/')

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/handbook')
  })

  it('lists only the session workspaces in the switcher', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const menu = await openSwitcher(user)
    const items = within(menu).getAllByRole('menuitemradio')

    expect(items.map((item) => item.textContent)).toEqual(['Alpha', 'Beta'])
    expect(within(menu).getByRole('menuitemradio', { name: 'Alpha' })).toHaveAttribute('aria-checked', 'true')
  })

  it('moves to the same section in another workspace, and the menus follow', async () => {
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/vendors')

    expect(await screen.findByRole('heading', { level: 1, name: 'Vendors in Alpha' })).toBeInTheDocument()

    const menu = await openSwitcher(user)
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Beta' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Vendors in Beta' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/beta/vendors')

    const hrefsIn = (name: string) =>
      within(screen.getByRole('navigation', { name }))
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))

    expect(hrefsIn('Main menu')).toEqual(['/w/beta/handbook', '/w/beta/vendors', '/w/beta/projects', '/w/beta/systems', '/w/beta/people'])
    expect(hrefsIn('Beta sections')).toEqual(['/w/beta/settings'])
  })

  it('marks the current section in the top menu', async () => {
    renderApp(fakeSessionSource({ session }), '/w/beta/systems')

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })

    expect(within(nav).getByRole('link', { name: 'Systems' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Handbook' })).not.toHaveAttribute('aria-current')
  })

  it('changes section from the top menu', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const nav = await screen.findByRole('navigation', { name: 'Main menu' })
    await user.click(within(nav).getByRole('link', { name: 'People' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'People in Alpha' })).toBeInTheDocument()
  })

  it.each([
    ['a workspace that does not exist', '/w/nowhere/handbook'],
    ['a workspace outside the session', '/w/elsewhere/handbook'],
    ['an unknown section', '/w/alpha/invoices'],
    ['a path outside the app', '/no/such/page'],
  ])('shows not found for %s', async (_case, path) => {
    renderApp(fakeSessionSource({ session }), path)

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('says so when the person has no workspaces', async () => {
    renderApp(fakeSessionSource({ session: { ...session, workspaces: [] } }), '/')

    expect(await screen.findByRole('heading', { name: 'You are not in any workspace yet' })).toBeInTheDocument()
  })

  it('shows an error when the session cannot be read, and the shell after a retry', async () => {
    const source = fakeSessionSource({ session })
    let apiUp = false
    source.getSession.mockImplementation(() =>
      apiUp ? Promise.resolve({ kind: 'signedIn', session }) : Promise.reject(new Error('the API is down')),
    )
    const { user } = renderApp(source, '/w/alpha/handbook')

    expect(await screen.findByRole('alert')).toHaveTextContent('the API is down')

    apiUp = true
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).toBeInTheDocument()
  })

  it('shows the account and signs out from the account menu', async () => {
    const source = fakeSessionSource({ session })
    const { user } = renderApp(source, '/w/alpha/handbook')

    const menu = await openAccountMenu(user)

    expect(menu).toHaveTextContent('test.person@example.invalid')

    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))

    expect(source.signOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('heading', { name: 'You have signed out' })).toBeInTheDocument()
  })

  it('starts Google sign-in again from the signed-out page', async () => {
    const source = fakeSessionSource({ session })
    const { user } = renderApp(source, '/w/alpha/vendors')

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    await user.click(await screen.findByRole('button', { name: 'Sign in with Google' }))

    expect(source.signIn).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'You have signed out' })).toBeInTheDocument()
  })

  it('retries sign-out, not sign-in, when sign-out fails', async () => {
    const source = fakeSessionSource({ session })
    source.signOut.mockRejectedValueOnce(new Error('the network dropped'))
    const { user } = renderApp(source, '/w/alpha/handbook')

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))

    expect(await screen.findByRole('heading', { name: 'Lumen could not sign you out' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('the network dropped')

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('heading', { name: 'You have signed out' })).toBeInTheDocument()
    expect(source.signOut).toHaveBeenCalledTimes(2)
  })

  it('goes back to the session when the person gives up on a failed sign-out', async () => {
    const source = fakeSessionSource({ session })
    source.signOut.mockRejectedValueOnce(new Error('the network dropped'))
    const { user } = renderApp(source, '/w/beta/people')

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    await user.click(await screen.findByRole('button', { name: `Back to ${testBrand.name}` }))

    expect(await screen.findByRole('heading', { level: 1, name: 'People in Beta' })).toBeInTheDocument()
  })

  it('links to the service status page, which links back to the same screen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline in tests'))),
    )
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/beta/systems')

    const menu = await openAccountMenu(user)
    const statusLink = within(menu).getByRole('menuitem', { name: 'Service status' })

    expect(statusLink).toHaveAttribute('href', '/status')

    await user.click(statusLink)

    expect(await screen.findByRole('heading', { level: 1, name: 'Service status' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/status')
    expect(screen.getByRole('link', { name: `Back to ${testBrand.name}` })).toHaveAttribute('href', '/w/beta/systems')
  })

  it('links the status page back to / when opened directly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline in tests'))),
    )
    renderApp(fakeSessionSource({ session }), '/status')

    expect(await screen.findByRole('link', { name: `Back to ${testBrand.name}` })).toHaveAttribute('href', '/')
  })

  it('opens a workspace at its handbook', async () => {
    const { router } = renderApp(fakeSessionSource({ session }), '/w/beta')

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Beta' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/beta/handbook')
  })

  it('has a skip link to the main content', async () => {
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const skip = await screen.findByRole('link', { name: 'Skip to content' })

    expect(skip).toHaveAttribute('href', '#main-content')
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content')
  })

  it('moves focus to the heading after navigation, but not on first load', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).not.toHaveFocus()

    await user.click(within(screen.getByRole('navigation', { name: 'Main menu' })).getByRole('link', { name: 'Vendors' }))

    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Vendors in Alpha' })).toHaveFocus())

    const menu = await openSwitcher(user)
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Beta' }))

    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Vendors in Beta' })).toHaveFocus())
  })
})

describe('the phone drawer', () => {
  it('opens the rail in a dialog', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const drawer = await openDrawer(user)

    expect(within(drawer).getByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
  })

  it('closes after choosing a section', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const drawer = await openDrawer(user)
    await user.click(within(drawer).getByRole('link', { name: 'Projects' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Projects in Alpha' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Projects in Alpha' })).toHaveFocus())
  })

  it('closes after choosing a workspace, and opens that workspace', async () => {
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/people')

    const drawer = await openDrawer(user)
    const menu = await openSwitcher(user, drawer)
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Beta' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'People in Beta' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/beta/people')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes with its close button', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const drawer = await openDrawer(user)
    await user.click(within(drawer).getByRole('button', { name: 'Close navigation' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveFocus()
  })

  it('closes when the window widens past the phone layout', async () => {
    const media = stubMatchMedia()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    await openDrawer(user)
    act(() => media.widen())

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('focus after navigation', () => {
  /** The account pages' reads, so their screens load for these tests. */
  function stubAccountApi() {
    return stubApi({
      'GET /v1/api-keys': () => Response.json({ keys: [] }),
      'GET /v1/invitations': () => Response.json({ invitations: [] }),
    })
  }

  /**
   * Waits for focus to reach the heading, then checks again after a pause. A
   * menu that closes can hand focus back to its trigger a moment later, so one
   * check would miss it.
   */
  async function expectFocusToSettle(name: string): Promise<void> {
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name })).toHaveFocus())
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
    expect(screen.getByRole('heading', { level: 1, name })).toHaveFocus()
  }

  it('moves focus from a workspace page to an account page', async () => {
    stubAccountApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'API keys' }))

    await expectFocusToSettle('API keys')
  })

  it('moves focus from one account page to another', async () => {
    stubAccountApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/account/api-keys', { from: '/w/beta/handbook' })

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Your invitations' }))

    await expectFocusToSettle('Invitations')
  })

  it('moves focus from an account page to a section in the top menu', async () => {
    stubAccountApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/account/api-keys', { from: '/w/beta/handbook' })

    await user.click(within(await screen.findByRole('navigation', { name: 'Main menu' })).getByRole('link', { name: 'Vendors' }))

    await expectFocusToSettle('Vendors in Beta')
  })

  it('shows the switcher and settings in the sidebar of an account page, and marks no top menu item', async () => {
    stubAccountApi()
    renderApp(fakeSessionSource({ session }), '/account/api-keys', { from: '/w/beta/handbook' })

    const sidebar = await screen.findByRole('navigation', { name: 'Beta sections' })

    expect(within(sidebar).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/w/beta/settings'])
    expect(
      within(screen.getByRole('navigation', { name: 'Main menu' }))
        .getAllByRole('link')
        .filter((link) => link.hasAttribute('aria-current')),
    ).toEqual([])
  })

  it('does not move focus on first load of an account page', async () => {
    stubAccountApi()
    renderApp(fakeSessionSource({ session }), '/account/api-keys', { from: '/w/beta/handbook' })

    expect(await screen.findByRole('heading', { level: 1, name: 'API keys' })).not.toHaveFocus()
  })

  it('does not move focus when a redirect replaces the address', async () => {
    stubAccountApi()
    renderApp(fakeSessionSource({ session }), '/w/alpha')

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).not.toHaveFocus()
  })
})

describe('repeat actions', () => {
  it('returns focus to the switcher when the current workspace is chosen again', async () => {
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const menu = await openSwitcher(user)
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Alpha' }))

    expect(router.state.location.pathname).toBe('/w/alpha/handbook')
    await waitFor(() => expect(screen.getByRole('button', { name: /workspace/i })).toHaveFocus())
  })

  it('calls signOut once when the sign-out retry is clicked twice', async () => {
    const source = fakeSessionSource({ session })
    source.signOut.mockRejectedValueOnce(new Error('the network dropped'))
    const { user } = renderApp(source, '/w/alpha/handbook')

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    await screen.findByRole('heading', { name: 'Lumen could not sign you out' })

    // The retry never answers, so the page stays in its pending state.
    source.signOut.mockImplementation(() => new Promise<void>(() => undefined))
    await user.dblClick(screen.getByRole('button', { name: 'Try again' }))

    // One call from the menu, and one from the retry despite two clicks.
    expect(source.signOut).toHaveBeenCalledTimes(2)
    const retry = screen.getByRole('button', { name: 'Signing out…' })
    expect(retry).toBeDisabled()
    expect(retry).toHaveAttribute('aria-busy', 'true')
  })
})
