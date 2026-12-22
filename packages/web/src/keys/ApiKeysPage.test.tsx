import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

const ownerSession: Session = {
  account: { name: 'Owner Person', email: 'owner@example.invalid' },
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' }],
  canViewAuditLog: true,
  platformAdmin: false,
}

const editorSession: Session = {
  ...ownerSession,
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' }],
}

function key(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    accountId: 'acc-owner',
    personName: 'Owner Person',
    name,
    role: 'viewer',
    status: 'active',
    display: 'lum_…a1b2',
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    firstUsedAt: null,
    ...overrides,
  }
}

const keys = [
  key('key-deploy', 'Deploys', { role: 'editor', lastUsedAt: '2026-11-20T10:00:00.000Z', firstUsedAt: '2026-11-02T10:00:00.000Z' }),
  key('key-old', 'Old import', { status: 'revoked', display: 'lum_…9z9z' }),
]

/** The person's own key routes. */
function keysApi(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /v1/api-keys': () => Response.json({ keys }),
    ...extra,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the API keys page', () => {
  it('lists the person’s own keys, marks a revoked one, and offers revoke only for an active one', async () => {
    keysApi()
    renderApp(fakeSessionSource({ session: ownerSession }), '/account/api-keys')

    const panel = within(await screen.findByRole('region', { name: 'Your keys' }))
    const deploys = (await panel.findByText('Deploys')).closest('tr') as HTMLElement

    expect(within(deploys).getByText('Editor')).toBeInTheDocument()
    expect(within(deploys).getByText('lum_…a1b2')).toBeInTheDocument()
    expect(within(deploys).getByRole('button', { name: 'Revoke Deploys' })).toBeInTheDocument()

    const old = panel.getByText('Old import').closest('tr') as HTMLElement
    expect(within(old).getByText('Revoked')).toBeInTheDocument()
    expect(within(old).queryByRole('button', { name: 'Revoke Old import' })).toBeNull()
  })

  it('makes a key, shows its secret once, and drops the secret when it is dismissed', async () => {
    const api = keysApi({
      'POST /v1/api-keys': () => Response.json({ key: key('key-new', 'Nightly import'), secret: 'lum_secret_value_0042' }, { status: 201 }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/account/api-keys')
    const panel = within(await screen.findByRole('region', { name: 'Your keys' }))
    // A key's name is shown in record history (VEL-545), so the screen says so before one is named.
    expect(panel.getByText('Colleagues who can read a record will see the key’s name in its history.')).toBeInTheDocument()

    await user.type(panel.getByRole('textbox', { name: 'Key name' }), 'Nightly import')
    await user.click(panel.getByRole('button', { name: 'Make key' }))

    const secret = await screen.findByRole('region', { name: 'Secret for Nightly import' })
    expect(within(secret).getByLabelText('The key Nightly import')).toHaveTextContent('lum_secret_value_0042')
    expect(api.sent('POST', '/v1/api-keys').map((request) => request.body)).toEqual([{ name: 'Nightly import', role: 'viewer' }])

    await user.click(within(secret).getByRole('button', { name: 'I have copied it' }))
    expect(screen.queryByText('lum_secret_value_0042')).toBeNull()
  })

  it('says what went wrong when the server refuses a new key', async () => {
    keysApi({
      'POST /v1/api-keys': () => refusal(409, 'no_workspace'),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/account/api-keys')
    const panel = within(await screen.findByRole('region', { name: 'Your keys' }))

    await user.type(panel.getByRole('textbox', { name: 'Key name' }), 'Alone')
    await user.click(panel.getByRole('button', { name: 'Make key' }))

    expect(await screen.findByText('You are not a member of any workspace, so a key would reach nothing. Ask an owner to add you.')).toBeInTheDocument()
  })

  it('asks before it revokes, then revokes and says so', async () => {
    const api = keysApi({
      'POST /v1/api-keys/key-deploy/revoke': () => Response.json({ key: key('key-deploy', 'Deploys', { status: 'revoked', role: 'editor' }) }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/account/api-keys')
    const panel = within(await screen.findByRole('region', { name: 'Your keys' }))

    await user.click(await panel.findByRole('button', { name: 'Revoke Deploys' }))
    const dialog = await screen.findByRole('dialog', { name: 'Revoke the key Deploys?' })
    expect(api.sent('POST', '/v1/api-keys/key-deploy/revoke')).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Revoked the key Deploys.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/api-keys/key-deploy/revoke')).toHaveLength(1)
  })

  it('is open to any signed-in person, not only an owner', async () => {
    keysApi()
    renderApp(fakeSessionSource({ session: editorSession }), '/account/api-keys')

    expect(await screen.findByRole('region', { name: 'Your keys' })).toBeInTheDocument()
    expect(await screen.findByText('Deploys')).toBeInTheDocument()
  })

  it('opens from the account menu', async () => {
    keysApi({
      'GET /v1/workspaces/alpha/members': () => Response.json({ members: [] }),
      'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations: [] }),
      'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [] }),
      'GET /v1/workspaces/alpha/api-keys': () => Response.json({ keys: [] }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')

    await user.click(await screen.findByRole('button', { name: 'Account menu for Owner Person' }))
    const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'API keys' })
    expect(item).toHaveAttribute('href', '/account/api-keys')
    await user.click(item)

    expect(await screen.findByRole('heading', { level: 1, name: 'API keys' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
  })

  it('sends the old /api-keys address to the new one', async () => {
    keysApi()
    const { router } = renderApp(fakeSessionSource({ session: ownerSession }), '/api-keys')

    expect(await screen.findByRole('heading', { level: 1, name: 'API keys' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/account/api-keys')
  })
})
