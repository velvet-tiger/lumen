import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { Session } from '../session/session.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

// Deliberately not the placeholder's workspaces, so a test cannot pass by
// accident against the placeholder data.
const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha' },
    { id: 'ws-2', slug: 'beta', name: 'Beta' },
  ],
}

async function openSwitcher(user: ReturnType<typeof renderApp>['user']): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: /workspace/i }))

  return screen.findByRole('menu')
}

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

  it('moves to the same section in another workspace, and the rail follows', async () => {
    const { user, router } = renderApp(fakeSessionSource({ session }), '/w/alpha/vendors')

    expect(await screen.findByRole('heading', { level: 1, name: 'Vendors in Alpha' })).toBeInTheDocument()

    const menu = await openSwitcher(user)
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Beta' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Vendors in Beta' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/beta/vendors')

    const nav = screen.getByRole('navigation', { name: 'Beta sections' })
    const hrefs = within(nav)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'))

    expect(hrefs).toEqual([
      '/w/beta/handbook',
      '/w/beta/vendors',
      '/w/beta/projects',
      '/w/beta/systems',
      '/w/beta/people',
      '/w/beta/search',
    ])
  })

  it('marks the current section in the rail', async () => {
    renderApp(fakeSessionSource({ session }), '/w/beta/systems')

    const nav = await screen.findByRole('navigation', { name: 'Beta sections' })

    expect(within(nav).getByRole('link', { name: 'Systems' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Handbook' })).not.toHaveAttribute('aria-current')
  })

  it('changes section from the rail', async () => {
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    const nav = await screen.findByRole('navigation', { name: 'Alpha sections' })
    await user.click(within(nav).getByRole('link', { name: 'People' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'People in Alpha' })).toBeInTheDocument()
  })

  it.each([
    ['a workspace that does not exist', '/w/nowhere/handbook'],
    ['a workspace outside the session', '/w/company/handbook'],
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

  it('shows an error, with a retry, when the session cannot be read', async () => {
    const source = fakeSessionSource({ failure: new Error('the API is down') })
    const { user } = renderApp(source, '/w/alpha/handbook')

    expect(await screen.findByRole('alert')).toHaveTextContent('the API is down')

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(source.getSession).toHaveBeenCalledTimes(2)
  })

  it('shows the account and signs out from the account menu', async () => {
    const source = fakeSessionSource({ session })
    const { user } = renderApp(source, '/w/alpha/handbook')

    await user.click(await screen.findByRole('button', { name: 'Account menu for Test Person' }))
    const menu = await screen.findByRole('menu')

    expect(menu).toHaveTextContent('test.person@example.invalid')

    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))

    expect(source.signOut).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('heading', { name: 'You have signed out' })).toBeInTheDocument()
  })

  it('shows no placeholder badge for a real session source', async () => {
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })

    expect(screen.queryByText('Placeholder session')).not.toBeInTheDocument()
  })
})
