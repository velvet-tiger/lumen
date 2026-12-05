import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

const ADDRESS = 'https://au.kelpiecrm.com'
const KEY = 'kp_live_example_key_1234'

const ownerSession: Session = {
  account: { name: 'Owner Person', email: 'owner@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: true,
  platformAdmin: false,
}

const editorSession: Session = {
  ...ownerSession,
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' }],
}

const DISCONNECTED = { status: 'disconnected', baseUrl: null, keyLastFour: null, kelpieWorkspace: null, lastError: null, lastCheckedAt: null }

const WORKING = {
  status: 'working',
  baseUrl: ADDRESS,
  keyLastFour: '1234',
  kelpieWorkspace: { id: 'kelpie-ws-1', name: 'Garden Works' },
  lastError: null,
  lastCheckedAt: '2026-12-01T10:00:00.000Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * The owner's Settings section, with a Kelpie connection that answers `initial`
 * until a test changes `state.kelpie`. Members and tags are empty; they are not this test's subject.
 */
function ownerApi(initial: Record<string, unknown>) {
  const state = { kelpie: initial }
  const api = stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json({ members: [] }),
    'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations: [] }),
    'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [] }),
    'GET /v1/workspaces/alpha/kelpie': () => Response.json({ kelpie: state.kelpie }),
  })

  return { api, state }
}

async function openSettings(user: UserEvent): Promise<void> {
  await user.click(within(await screen.findByRole('navigation', { name: 'Alpha sections' })).getByRole('link', { name: 'Settings' }))
}

async function kelpiePanel() {
  return within(await screen.findByRole('region', { name: 'Kelpie Cloud' }))
}

describe('the Kelpie Cloud connection, for an owner', () => {
  it('shows a connection not yet made, with the Kelpie Cloud address filled in and the key hidden', async () => {
    ownerApi(DISCONNECTED)
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    expect(panel.getByText('Not connected')).toBeInTheDocument()
    expect(panel.getByRole('textbox', { name: 'Kelpie Cloud address' })).toHaveValue(ADDRESS)
    expect(panel.getByLabelText('Workspace key')).toHaveAttribute('type', 'password')
    expect(panel.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: 'Test connection' })).toBeNull()
  })

  it('connects with the key, shows the Kelpie workspace it reaches, and clears the key field', async () => {
    const { api, state } = ownerApi(DISCONNECTED)
    api.on('PUT', '/v1/workspaces/alpha/kelpie', () => {
      state.kelpie = WORKING
      return Response.json({ kelpie: WORKING })
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    await user.type(panel.getByLabelText('Workspace key'), KEY)
    await user.click(panel.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByText('Connected to the Kelpie workspace Garden Works.')).toBeInTheDocument()
    expect(api.sent('PUT', '/v1/workspaces/alpha/kelpie')[0]?.body).toEqual({ baseUrl: ADDRESS, apiKey: KEY })
    expect(panel.getByText('Working')).toBeInTheDocument()
    expect(panel.getByText('Ends in 1234')).toBeInTheDocument()
    expect(panel.getByLabelText('Workspace key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(KEY)
  })

  it('shows a saved key that Kelpie refuses as failing, with the reason', async () => {
    const lastError = 'Kelpie refused the key. Check that it is a workspace key and has not been revoked.'
    ownerApi({ ...WORKING, status: 'failing', kelpieWorkspace: null, lastError })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    expect(panel.getByText('Failing')).toBeInTheDocument()
    expect(panel.getByText(lastError)).toBeInTheDocument()
    expect(panel.getByRole('button', { name: 'Save and check' })).toBeInTheDocument()
  })

  it('shows a refused address as the message that explains it, and still clears the key', async () => {
    const { api } = ownerApi(DISCONNECTED)
    api.on('PUT', '/v1/workspaces/alpha/kelpie', () => refusal(400, 'invalid_address'))
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    const address = panel.getByRole('textbox', { name: 'Kelpie Cloud address' })
    await user.clear(address)
    await user.type(address, 'http://au.kelpiecrm.com')
    await user.type(panel.getByLabelText('Workspace key'), KEY)
    await user.click(panel.getByRole('button', { name: 'Connect' }))

    expect(
      await screen.findByText('Check the address. Lumen sends the key only to Kelpie Cloud over https, or to a local address on this computer.'),
    ).toBeInTheDocument()
    expect(panel.getByLabelText('Workspace key')).toHaveValue('')
  })

  it('tests the saved key and reports the Kelpie workspace it reaches', async () => {
    const { api } = ownerApi(WORKING)
    api.on('POST', '/v1/workspaces/alpha/kelpie/test', () => Response.json({ kelpie: WORKING }))
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    await user.click(panel.getByRole('button', { name: 'Test connection' }))

    expect(await screen.findByText('The Kelpie key works. It reaches Garden Works.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/kelpie/test')).toHaveLength(1)
  })

  it('disconnects after the owner confirms, and says the address is kept', async () => {
    const { api, state } = ownerApi(WORKING)
    api.on('DELETE', '/v1/workspaces/alpha/kelpie', () => {
      state.kelpie = { ...DISCONNECTED, baseUrl: ADDRESS }
      return Response.json({ kelpie: state.kelpie })
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    await user.click(panel.getByRole('button', { name: 'Disconnect' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.click(dialog.getByRole('button', { name: 'Disconnect' }))

    expect(await screen.findByText('Removed the Kelpie key. The address is kept, so you need only the key to connect again.')).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/workspaces/alpha/kelpie')).toHaveLength(1)
  })

  it('is not shown to an editor of the workspace', async () => {
    const { api } = ownerApi(WORKING)
    const { user } = renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/handbook')
    await openSettings(user)

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings for Alpha' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Kelpie Cloud' })).toBeNull()
    expect(api.sent('GET', '/v1/workspaces/alpha/kelpie')).toHaveLength(0)
  })
})
