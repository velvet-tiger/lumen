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

const contractingEntities = [
  { id: 'ce-1', key: 'north', name: 'North', archived: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
  { id: 'ce-2', key: 'south', name: 'South', archived: true, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' },
]

const workspaces = [{ id: 'ws-1', slug: 'hub', name: 'Hub', memberCount: 2, createdAt: '2026-11-01T00:00:00.000Z' }]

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
    'GET /v1/contracting-entities': () => Response.json({ contractingEntities }),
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

    const member: Session = { ...admin, platformAdmin: false, workspaces: [{ id: 'ws-1', slug: 'hub', name: 'Hub', role: 'viewer' }] }
    const asMember = renderApp(fakeSessionSource({ session: member }), '/w/hub/handbook')
    await asMember.user.click(await screen.findByRole('button', { name: 'Account menu for Admin Person' }))
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Admin' })).not.toBeInTheDocument()
    asMember.unmount()

    const asAdmin = renderApp(fakeSessionSource({ session: { ...member, platformAdmin: true } }), '/w/hub/handbook')
    await asAdmin.user.click(await screen.findByRole('button', { name: 'Account menu for Admin Person' }))
    expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Admin' })).toHaveAttribute('href', '/admin')
  })

  it('shows "Page not found" when the server says the person is not an admin', async () => {
    const api = stubApi({
      'GET /v1/admin/workspaces': () => refusal(404, 'not_found'),
      'GET /v1/admin/accounts': () => refusal(404, 'not_found'),
      'GET /v1/contracting-entities': () => Response.json({ contractingEntities }),
    })
    renderApp(fakeSessionSource({ session: { ...admin, platformAdmin: false } }), '/admin')

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    // The panel waits for an admin read, so a non-admin never reads the list here.
    expect(api.sent('GET', '/v1/contracting-entities')).toHaveLength(0)
  })

  it('lists workspaces, accounts and addresses not yet signed in', async () => {
    adminApi()
    renderApp(fakeSessionSource({ session: admin }), '/admin')

    expect(await screen.findByRole('link', { name: 'Hub' })).toHaveAttribute('href', '/admin/workspaces/hub')
    expect(await screen.findByText('sam@example.invalid')).toBeInTheDocument()
    expect(screen.getByText('Platform admin')).toBeInTheDocument()
    expect(screen.getByText('waiting@example.invalid')).toBeInTheDocument()
    // An admin cannot revoke themselves, so it is not offered.
    expect(screen.queryByRole('button', { name: 'Revoke admin@example.invalid' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reinstate gone@example.invalid' })).toBeInTheDocument()
  })

  it('creates a workspace, suggesting the short name from the name, and reloads the session', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-2', slug: 'westfield', name: 'Westfield' } }, { status: 201 }))
    const source = fakeSessionSource({ session: admin })
    const { user } = renderApp(source, '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Westfield')
    expect(screen.getByRole('textbox', { name: 'Short name, for the address' })).toHaveValue('westfield')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Created Westfield.')
    expect(api.sent('POST', '/v1/admin/workspaces').map((request) => request.body)).toEqual([{ slug: 'westfield', name: 'Westfield' }])
    await waitFor(() => expect(source.getSession.mock.calls.length).toBeGreaterThan(2))
  })

  it('says so when the session cannot be read again after creating a workspace the admin owns', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-2', slug: 'westfield', name: 'Westfield' } }, { status: 201 }))
    const source = fakeSessionSource({ session: admin })
    const { user } = renderApp(source, '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Westfield')
    source.getSession.mockImplementation(() => Promise.reject(new Error('the API is down')))
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Created Westfield, but Lumen could not reload your session: the API is down')
  })

  it('says why the other accounts are missing from the owner picker when they cannot be read', async () => {
    stubApi({
      'GET /v1/admin/workspaces': () => Response.json({ workspaces }),
      'GET /v1/admin/accounts': () => Response.json({ error: 'boom' }, { status: 500 }),
      'GET /v1/invitations': () => Response.json({ invitations: [] }),
      'GET /v1/contracting-entities': () => Response.json({ contractingEntities }),
    })
    renderApp(fakeSessionSource({ session: admin }), '/admin')

    expect(await screen.findByText(/Could not load the other accounts/u)).toBeInTheDocument()
    expect(within(screen.getByRole('combobox', { name: 'First owner' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['You'])
  })

  it('makes another account the first owner when one is picked', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => Response.json({ workspace: { id: 'ws-3', slug: 'eastvale', name: 'Eastvale' } }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Eastvale')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'First owner' }), 'acc-sam')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await screen.findByRole('status')
    expect(api.sent('POST', '/v1/admin/workspaces').map((request) => request.body)).toEqual([{ slug: 'eastvale', name: 'Eastvale', ownerAccountId: 'acc-sam' }])
  })

  it('shows a refused create as a readable message', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/workspaces', () => refusal(409, 'slug_taken'))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Hub')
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

  it('lists the contracting entities, archived ones marked, and adds, renames, archives and restores them', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/contracting-entities', () =>
      Response.json({ contractingEntity: { ...contractingEntities[0], id: 'ce-3', key: 'east', name: 'East' } }, { status: 201 }),
    )
    api.on('PATCH', '/v1/admin/contracting-entities/ce-1', () => Response.json({ contractingEntity: { ...contractingEntities[0], name: 'North Pty' } }))
    api.on('POST', '/v1/admin/contracting-entities/ce-1/archive', () => Response.json({ contractingEntity: { ...contractingEntities[0], archived: true } }))
    api.on('POST', '/v1/admin/contracting-entities/ce-2/restore', () => Response.json({ contractingEntity: { ...contractingEntities[1], archived: false } }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    const panel = within(await screen.findByRole('region', { name: 'Contracting entities' }))
    expect(await panel.findByText('north')).toBeInTheDocument()
    expect(panel.getByText('Archived')).toBeInTheDocument()
    expect(api.sent('GET', '/v1/contracting-entities').every((request) => request.query === 'includeArchived=true')).toBe(true)

    await user.type(panel.getByRole('textbox', { name: 'Entity name' }), 'East')
    await user.type(panel.getByRole('textbox', { name: 'Entity key, stored on records' }), 'east')
    await user.click(panel.getByRole('button', { name: 'Add contracting entity' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Added the contracting entity East.')

    await user.click(panel.getByRole('button', { name: 'Rename North' }))
    const renameBox = panel.getByRole('textbox', { name: 'New name for North' })
    await user.clear(renameBox)
    await user.type(renameBox, 'North Pty')
    await user.click(panel.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Renamed North to North Pty.')).toBeInTheDocument()

    await user.click(panel.getByRole('button', { name: 'Archive North' }))
    expect(await screen.findByText('Archived the contracting entity North.')).toBeInTheDocument()
    await user.click(panel.getByRole('button', { name: 'Restore South' }))
    expect(await screen.findByText('Restored the contracting entity South.')).toBeInTheDocument()

    expect(api.sent('POST', '/v1/admin/contracting-entities').map((request) => request.body)).toEqual([{ key: 'east', name: 'East' }])
    expect(api.sent('PATCH', '/v1/admin/contracting-entities/ce-1').map((request) => request.body)).toEqual([{ name: 'North Pty' }])
  })

  it('shows a refused contracting entity as a readable message', async () => {
    const api = adminApi()
    api.on('POST', '/v1/admin/contracting-entities', () => refusal(409, 'contracting_entity_key_taken'))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin')

    const panel = within(await screen.findByRole('region', { name: 'Contracting entities' }))
    await user.type(panel.getByRole('textbox', { name: 'Entity name' }), 'Northern')
    await user.type(panel.getByRole('textbox', { name: 'Entity key, stored on records' }), 'north')
    await user.click(panel.getByRole('button', { name: 'Add contracting entity' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Another contracting entity already uses that key.')
  })
})

describe('slugFromName', () => {
  it.each([
    ['Westfield', 'westfield'],
    ['  Two  Words ', 'two-words'],
    ['Café & Co.', 'cafe-co'],
    ['---', ''],
  ])('turns %j into %j', (name, slug) => {
    expect(slugFromName(name)).toBe(slug)
  })
})
