import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { brand } from '../../instance/brand.ts'
import type { Session } from '../session/session.ts'
import { stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

// Deliberately not the decided workspaces (Company, Nextrad, Literad), so a
// test cannot pass by accident against real names.
const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'owner' },
  ],
  canViewAuditLog: true,
  platformAdmin: true,
}

const gamma = { id: 'ws-3', slug: 'gamma', name: 'Gamma' }

/** Answers each account page's reads with an empty result. */
function stubAccountPages() {
  return stubApi({
    'GET /v1/audit': () => Response.json({ entries: [], nextCursor: null }),
    'GET /v1/api-keys': () => Response.json({ keys: [] }),
    'GET /v1/invitations': () => Response.json({ invitations: [] }),
    'GET /v1/admin/workspaces': () => Response.json({ workspaces: [{ ...gamma, memberCount: 1, createdAt: '2026-11-01T00:00:00.000Z' }] }),
    'GET /v1/admin/accounts': () => Response.json({ accounts: [], invitations: [] }),
    'GET /v1/admin/workspaces/gamma': () => Response.json({ workspace: gamma, members: [], invitations: [] }),
  })
}

type User = ReturnType<typeof renderApp>['user']

async function openAccountMenu(user: User): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Account menu for Test Person' }))

  return screen.findByRole('menu')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('account pages in the app shell', () => {
  it.each([
    ['the audit log', '/audit', 'Audit log'],
    ['API keys', '/account/api-keys', 'API keys'],
    ['invitations', '/invitations', 'Invitations'],
    ['the admin screens', '/admin', 'Admin'],
    ['one admin workspace', '/admin/workspaces/gamma', 'Gamma'],
  ])('shows %s inside the shell, with the first workspace in the rail', async (_case, path, heading) => {
    stubAccountPages()
    renderApp(fakeSessionSource({ session }), path)

    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content')
  })
})

describe('the rail on an account page', () => {
  it('shows the workspace the person came from', async () => {
    stubAccountPages()
    renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/beta/people' })

    expect(await screen.findByRole('navigation', { name: 'Beta sections' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Alpha sections' })).not.toBeInTheDocument()
  })

  it('falls back to the first workspace when the from names one the person is not in', async () => {
    stubAccountPages()
    renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/gamma/handbook' })

    expect(await screen.findByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
  })

  it('marks no section as current, because an account page has none', async () => {
    stubAccountPages()
    renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/beta/people' })

    const nav = await screen.findByRole('navigation', { name: 'Beta sections' })

    for (const link of within(nav).getAllByRole('link')) {
      expect(link).not.toHaveAttribute('aria-current')
    }
  })

  it('returns focus to the account menu when the current page is chosen again', async () => {
    stubAccountPages()
    const { user } = renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/beta/people' })

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Audit log' }))

    const trigger = screen.getByRole('button', { name: 'Account menu for Test Person' })
    await waitFor(() => expect(trigger).toHaveFocus())
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
    expect(trigger).toHaveFocus()
  })

  it('keeps the same workspace when moving from one account page to another', async () => {
    stubAccountPages()
    const { user, router } = renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/beta/people' })

    const menu = await openAccountMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'API keys' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'API keys' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/account/api-keys')
    expect(screen.getByRole('navigation', { name: 'Beta sections' })).toBeInTheDocument()
  })

  it('keeps the same workspace through the admin workspace page and back', async () => {
    stubAccountPages()
    const { user, router } = renderApp(fakeSessionSource({ session }), '/admin', { from: '/w/beta/people' })

    await user.click(await screen.findByRole('link', { name: 'Gamma' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Gamma' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin/workspaces/gamma')
    expect(screen.getByRole('navigation', { name: 'Beta sections' })).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Back to admin' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Admin' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/admin')
    expect(screen.getByRole('navigation', { name: 'Beta sections' })).toBeInTheDocument()
  })

  it('opens the rail workspace at its default section when it is chosen again on an account page', async () => {
    stubAccountPages()
    const { user, router } = renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/alpha/people' })

    await user.click(await screen.findByRole('button', { name: /workspace/i }))
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: 'Alpha' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/handbook')
  })

  it('opens the chosen workspace at its default section when the switcher changes it', async () => {
    stubAccountPages()
    const { user, router } = renderApp(fakeSessionSource({ session }), '/audit', { from: '/w/beta/people' })

    await user.click(await screen.findByRole('button', { name: /workspace/i }))
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: 'Alpha' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Alpha' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/alpha/handbook')
  })
})

describe('a person with no workspace', () => {
  it('reaches their invitations in the plain frame, with a link back to /', async () => {
    stubAccountPages()
    renderApp(fakeSessionSource({ session: { ...session, workspaces: [] } }), '/invitations')

    expect(await screen.findByRole('heading', { level: 1, name: 'Invitations' })).toBeInTheDocument()
    expect(await screen.findByText('You have no invitations waiting.')).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: `Back to ${brand.name}` })).toHaveAttribute('href', '/')
  })
})
