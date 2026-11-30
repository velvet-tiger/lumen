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

/** The Settings screen's own reads, plus the key routes. Only an owner's screen asks for keys. */
function settingsApi(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json({ members: [] }),
    'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations: [] }),
    'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [] }),
    'GET /v1/workspaces/alpha/api-keys': () => Response.json({ keys }),
    ...extra,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('API keys in workspace settings, for an owner', () => {
  it('lists the keys, marks a revoked one, and offers revoke only for an active one', async () => {
    settingsApi()
    renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')

    const panel = within(await screen.findByRole('region', { name: 'API keys' }))
    const deploys = (await panel.findByText('Deploys')).closest('tr') as HTMLElement

    expect(within(deploys).getByText('Editor')).toBeInTheDocument()
    expect(within(deploys).getByText('lum_…a1b2')).toBeInTheDocument()
    expect(within(deploys).getByRole('button', { name: 'Revoke Deploys' })).toBeInTheDocument()

    const old = panel.getByText('Old import').closest('tr') as HTMLElement
    expect(within(old).getByText('Revoked')).toBeInTheDocument()
    expect(within(old).queryByRole('button', { name: 'Revoke Old import' })).toBeNull()
  })

  it('creates a key, shows its secret once, and drops the secret when it is dismissed', async () => {
    const api = settingsApi({
      'POST /v1/workspaces/alpha/api-keys': () => Response.json({ key: key('key-new', 'Nightly import'), secret: 'lum_secret_value_0042' }, { status: 201 }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')
    const panel = within(await screen.findByRole('region', { name: 'API keys' }))

    await user.type(panel.getByRole('textbox', { name: 'Key name' }), 'Nightly import')
    await user.click(panel.getByRole('button', { name: 'Create key' }))

    const secret = await screen.findByRole('region', { name: 'Secret for Nightly import' })
    expect(within(secret).getByLabelText('The key Nightly import')).toHaveTextContent('lum_secret_value_0042')
    expect(api.sent('POST', '/v1/workspaces/alpha/api-keys').map((request) => request.body)).toEqual([{ name: 'Nightly import', role: 'viewer' }])

    await user.click(within(secret).getByRole('button', { name: 'I have copied it' }))
    expect(screen.queryByText('lum_secret_value_0042')).toBeNull()
  })

  it('says what went wrong when the server refuses a new key', async () => {
    settingsApi({
      'POST /v1/workspaces/alpha/api-keys': () => refusal(400, 'invalid_input'),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')
    const panel = within(await screen.findByRole('region', { name: 'API keys' }))

    await user.type(panel.getByRole('textbox', { name: 'Key name' }), 'Bad')
    await user.click(panel.getByRole('button', { name: 'Create key' }))

    expect(await screen.findByText('Check the name and the role, then try again.')).toBeInTheDocument()
  })

  it('asks before it revokes, then revokes and says so', async () => {
    const api = settingsApi({
      'POST /v1/workspaces/alpha/api-keys/key-deploy/revoke': () => Response.json({ key: key('key-deploy', 'Deploys', { status: 'revoked', role: 'editor' }) }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')
    const panel = within(await screen.findByRole('region', { name: 'API keys' }))

    await user.click(await panel.findByRole('button', { name: 'Revoke Deploys' }))
    const dialog = await screen.findByRole('dialog', { name: 'Revoke the key Deploys?' })
    expect(api.sent('POST', '/v1/workspaces/alpha/api-keys/key-deploy/revoke')).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Revoked the key Deploys.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/api-keys/key-deploy/revoke')).toHaveLength(1)
  })

  it('is not shown to an editor', async () => {
    settingsApi()
    renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')

    expect(await screen.findByRole('region', { name: 'Tags' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'API keys' })).toBeNull()
  })
})
