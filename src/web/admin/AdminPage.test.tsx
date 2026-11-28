import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { slugFromName } from './slugFromName.ts'

const admin: Session = {
  account: { name: 'Admin Person', email: 'admin@example.invalid' },
  workspaces: [],
  canViewAuditLog: true,
  platformAdmin: true,
}

const workspaces = [{ id: 'ws-1', slug: 'company', name: 'Company', memberCount: 2, createdAt: '2026-11-01T00:00:00.000Z' }]

const accounts = {
  accounts: [
    { id: 'acc-admin', name: 'Admin Person', email: 'admin@example.invalid', createdAt: '2026-11-01T00:00:00.000Z', platformAdmin: true, access: 'signed_in' },
    { id: 'acc-sam', name: 'Sam Person', email: 'sam@example.invalid', createdAt: '2026-11-02T00:00:00.000Z', platformAdmin: false, access: 'signed_in' },
    { id: 'acc-gone', name: 'Gone Person', email: 'gone@example.invalid', createdAt: '2026-11-03T00:00:00.000Z', platformAdmin: false, access: 'revoked' },
  ],
  invitations: [{ id: 'si-1', email: 'waiting@example.invalid', invitedAt: '2026-11-04T00:00:00.000Z', state: 'invited' }],
}

function adminApi() {
  return stubApi({
    'GET /v1/admin/workspaces': () => Response.json({ workspaces }),
    'GET /v1/admin/accounts': () => Response.json(accounts),
    'GET /v1/invitations': () => Response.json({ invitations: [] }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the admin page', () => {
  it('is offered to a platform admin with no workspace, and in the account menu, and to nobody else', async () => {
    adminApi()
    const { user, unmount } = renderApp(fakeSessionSource({ session: admin }), '/')

    await user.click(await screen.findByRole('link', { name: 'Open the admin screens' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Admin' })).toBeInTheDocument()
    unmount()

    const member: Session = { ...admin, platformAdmin: false, workspaces: [{ id: 'ws-1', slug: 'company', name: 'Company', role: 'viewer' }] }
    const asMember = renderApp(fakeSessionSource({ session: member }), '/w/company/handbook')
    await asMember.user.click(await screen.findByRole('button', { name: 'Account menu for Admin Person' }))
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Admin' })).not.toBeInTheDocument()
    asMember.unmount()

    const asAdmin = renderApp(fakeSessionSource({ session: { ...member, platformAdmin: true } }), '/w/company/handbook')
    await asAdmin.user.click(await screen.findByRole('button', { name: 'Account menu for Admin Person' }))
    expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Admin' })).toHaveAttribute('href', '/admin')
  })

  it('shows "Page not found" when the server says the person is not an admin', async () => {
    stubApi({
      'GET /v1/admin/workspaces': () => refusal(404, 'not_found'),
      'GET /v1/admin/accounts': () => refusal(404, 'not_found'),
    })
    renderApp(fakeSessionSource({ session: { ...admin, platformAdmin: false } }), '/admin')

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })

  it('lists workspaces, accounts and addresses not yet signed in', async () => {
    adminApi()
    renderApp(fakeSessionSource({ session: admin }), '/admin')

    expect(await screen.findByRole('link', { name: 'Company' })).toHaveAttribute('href', '/admin/workspaces/company')
    expect(await screen.findByText('sam@example.invalid')).toBeInTheDocument()
    expect(screen.getByText('Platform admin')).toBeInTheDocument()
    expect(screen.getByText('waiting@example.invalid')).toBeInTheDocument()
    // An admin cannot revoke themselves, so it is not offered.
    expect(screen.queryByRole('button', { name: 'Revoke admin@example.invalid' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reinstate gone@example.invalid' })).toBeInTheDocument()
  })

  it('creates a workspace, suggesting the short name from the name, and reloads the session', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-2', slug: 'nextrad', name: 'Nextrad' } }, { status: 201 }))
    const source = fakeSessionSource({ session: admin })
    const { user } = renderApp(source, '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Nextrad')
    expect(screen.getByRole('textbox', { name: 'Short name, for the address' })).toHaveValue('nextrad')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Created Nextrad.')
    expect(api.sent('POST', '/v1/admin/workspaces').map((request) => request.body)).toEqual([{ slug: 'nextrad', name: 'Nextrad' }])
    await waitFor(() => expect(source.getSession.mock.calls.length).toBeGreaterThan(2))
  })

  it('says so when the session cannot be read again after creating a workspace the admin owns', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-2', slug: 'nextrad', name: 'Nextrad' } }, { status: 201 }))
    const source = fakeSessionSource({ session: admin })
    const { user } = renderApp(source, '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Nextrad')
    source.getSession.mockImplementation(() => Promise.reject(new Error('the API is down')))
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Created Nextrad, but Lumen could not reload your session: the API is down')
  })

  it('says why the other accounts are missing from the owner picker when they cannot be read', async () => {
    stubApi({
      'GET /v1/admin/workspaces': () => Response.json({ workspaces }),
      'GET /v1/admin/accounts': () => Response.json({ error: 'boom' }, { status: 500 }),
      'GET /v1/invitations': () => Response.json({ invitations: [] }),
    })
    renderApp(fakeSessionSource({ session: admin }), '/admin')

    expect(await screen.findByText(/Could not load the other accounts/u)).toBeInTheDocument()
    expect(within(screen.getByRole('combobox', { name: 'First owner' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['You'])
  })

  it('makes another account the first owner when one is picked', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-3', slug: 'literad', name: 'Literad' } }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Literad')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'First owner' }), 'acc-sam')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await screen.findByRole('status')
    expect(api.sent('POST', '/v1/admin/workspaces').map((request) => request.body)).toEqual([{ slug: 'literad', name: 'Literad', ownerAccountId: 'acc-sam' }])
  })

  it('shows a refused create as a readable message', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => refusal(409, 'slug_taken'))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Company')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Another workspace already uses that short name.')
  })

  it('invites an address to sign in, revokes after confirming, and reinstates', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/accounts/invite', () => Response.json({ email: 'new@example.invalid' }, { status: 201 }))
    api.on('POST', '/v1/admin/accounts/revoke', () => Response.json({ changed: true, email: 'sam@example.invalid', sessionsEnded: 1 }))
    api.on('POST', '/v1/admin/accounts/reinstate', () => Response.json({ changed: true, email: 'gone@example.invalid' }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Invite an address to sign in' }), 'new@example.invalid')
    await user.click(screen.getByRole('button', { name: 'Invite to sign in' }))
    expect(await screen.findByRole('status')).toHaveTextContent('new@example.invalid may now sign in with Google.')

    await user.click(await screen.findByRole('button', { name: 'Revoke sam@example.invalid' }))
    expect(api.sent('POST', '/v1/admin/accounts/revoke')).toHaveLength(0)
    await user.click(within(await screen.findByRole('dialog', { name: 'Revoke sam@example.invalid?' })).getByRole('button', { name: 'Revoke access' }))
    expect(await screen.findByText(/Revoked sam@example.invalid/u)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reinstate gone@example.invalid' }))
    expect(await screen.findByText(/Reinstated gone@example.invalid/u)).toBeInTheDocument()

    expect(api.sent('POST', '/v1/admin/accounts/invite').map((request) => request.body)).toEqual([{ email: 'new@example.invalid' }])
    expect(api.sent('POST', '/v1/admin/accounts/revoke').map((request) => request.body)).toEqual([{ email: 'sam@example.invalid' }])
    expect(api.sent('POST', '/v1/admin/accounts/reinstate').map((request) => request.body)).toEqual([{ email: 'gone@example.invalid' }])
  })
})

describe('slugFromName', () => {
  it.each([
    ['Nextrad', 'nextrad'],
    ['  Two  Words ', 'two-words'],
    ['Café & Co.', 'cafe-co'],
    ['---', ''],
  ])('turns %j into %j', (name, slug) => {
    expect(slugFromName(name)).toBe(slug)
  })
})
