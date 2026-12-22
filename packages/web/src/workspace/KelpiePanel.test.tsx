import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'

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

const DISCONNECTED = {
  status: 'disconnected',
  baseUrl: null,
  keyLastFour: null,
  kelpieWorkspace: null,
  lastError: null,
  lastCheckedAt: null,
  webhookStatus: 'none',
  webhookFailure: null,
}

const WORKING = {
  status: 'working',
  baseUrl: ADDRESS,
  keyLastFour: '1234',
  kelpieWorkspace: { id: 'kelpie-ws-1', name: 'Garden Works' },
  lastError: null,
  lastCheckedAt: '2026-12-01T10:00:00.000Z',
  webhookStatus: 'registered',
  webhookFailure: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * The owner's Settings section, with a Kelpie connection that answers `initial`
 * until a test changes `state.kelpie`. Members and tags are empty; they are not this test's subject.
 */
const NO_UNMATCHED = { kind: 'read', kelpieWorkspaceName: 'Garden Works', people: [], members: [], ambiguous: [] }

function ownerApi(initial: Record<string, unknown>, matches: Record<string, unknown> = NO_UNMATCHED) {
  const state = { kelpie: initial, matches }
  const api = stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json({ members: [] }),
    'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations: [] }),
    'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [] }),
    'GET /v1/workspaces/alpha/kelpie': () => Response.json({ kelpie: state.kelpie }),
    'GET /v1/workspaces/alpha/kelpie/member-matches': () => Response.json({ matches: state.matches }),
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

describe('updates from Kelpie, for an owner (VEL-562)', () => {
  it('says Kelpie tells Lumen about changes when the webhook is registered', async () => {
    ownerApi(WORKING)
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    expect(panel.getByText('On. Kelpie tells Lumen when an item changes.')).toBeInTheDocument()
  })

  it('shows why the webhook is off, and says a test tries again, with no new controls', async () => {
    const webhookFailure = 'The key lacks a scope Lumen needs. It needs members:read, read:objects and pipeline_stages:read, and webhooks:write to keep references fresh.'
    ownerApi({ ...WORKING, webhookStatus: 'failing', webhookFailure })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    expect(panel.getByText(`Off. ${webhookFailure} Test the connection to try again.`)).toBeInTheDocument()
    expect(panel.getByText('Working')).toBeInTheDocument()
    expect(panel.getAllByRole('button').map((button) => button.textContent)).toEqual(['Save and check', 'Test connection', 'Disconnect'])
  })

  it('says a working check turns it on before one has', async () => {
    ownerApi({ ...WORKING, status: 'failing', lastError: 'Lumen has not checked this key yet.', webhookStatus: 'none' })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const panel = await kelpiePanel()
    expect(panel.getByText('Off. A working check turns it on.')).toBeInTheDocument()
  })
})

describe('unmatched people, for an owner (VEL-561)', () => {
  it('lists current people with no Kelpie user by name, Kelpie users with no person, and shared emails', async () => {
    ownerApi(WORKING, {
      kind: 'read',
      kelpieWorkspaceName: 'Garden Works',
      people: [{ id: 'person-1', name: 'Casey Poe' }],
      members: [{ name: 'Stranger', email: 'stranger@example.com', role: 'member' }],
      ambiguous: [
        {
          email: 'twin@example.com',
          members: [
            { name: 'Twin one', email: 'twin@example.com', role: 'member' },
            { name: 'Twin two', email: 'TWIN@example.com', role: 'admin' },
          ],
        },
      ],
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const section = within(await screen.findByRole('region', { name: 'Unmatched people' }))
    expect(within(await section.findByRole('list', { name: 'People with no Kelpie user' })).getByText('Casey Poe')).toBeInTheDocument()
    expect(within(section.getByRole('list', { name: 'Kelpie users with no person' })).getByText('Stranger (stranger@example.com, member)')).toBeInTheDocument()
    expect(within(section.getByRole('list', { name: 'Emails more than one Kelpie user has' })).getByText('twin@example.com: Twin one, Twin two')).toBeInTheDocument()
  })

  it('says so when everyone matches', async () => {
    ownerApi(WORKING)
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const section = within(await screen.findByRole('region', { name: 'Unmatched people' }))
    expect(await section.findByText('Every current person has a Kelpie user.')).toBeInTheDocument()
    expect(section.getByText('Every Kelpie user matches a current person.')).toBeInTheDocument()
  })

  it('shows why Kelpie cannot be read', async () => {
    ownerApi(WORKING, { kind: 'unavailable', reason: 'missing_scope', message: 'The key lacks a scope Lumen needs.' })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const section = within(await screen.findByRole('region', { name: 'Unmatched people' }))
    expect(await section.findByText('Lumen cannot read the Kelpie users. The key lacks a scope Lumen needs.')).toBeInTheDocument()
  })

  it('says to connect when the server finds no saved key', async () => {
    ownerApi(WORKING, { kind: 'not_connected' })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    const section = within(await screen.findByRole('region', { name: 'Unmatched people' }))
    expect(await section.findByText('Connect Kelpie Cloud to match people.')).toBeInTheDocument()
  })

  it('is not shown, and not read, before a connection is made', async () => {
    const { api } = ownerApi(DISCONNECTED)
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook')
    await openSettings(user)

    await kelpiePanel()
    expect(screen.queryByRole('region', { name: 'Unmatched people' })).toBeNull()
    expect(api.sent('GET', '/v1/workspaces/alpha/kelpie/member-matches')).toHaveLength(0)
  })
})

describe('an owner’s Settings when the instance has no Kelpie (VEL-763)', () => {
  it.each([
    ['another provider', ['example_desk']],
    ['no provider', []],
    ['a server that names none', undefined],
  ])('has no Kelpie panel and asks nothing about it, with %s', async (_case, externalRefProviders) => {
    const { api } = ownerApi(DISCONNECTED)
    const { externalRefProviders: _providers, ...rail } = testRail
    const sections = fakeSectionsSource({ rail: externalRefProviders === undefined ? rail : { ...rail, externalRefProviders } })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/handbook', undefined, sections)
    await openSettings(user)

    // The panels after Kelpie's are there, so the page has drawn past its place.
    expect(await screen.findByRole('region', { name: "Members' API keys" })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Kelpie Cloud' })).toBeNull()
    expect(api.sent('GET', '/v1/workspaces/alpha/kelpie')).toHaveLength(0)
    expect(document.body.textContent).not.toMatch(/kelpie/iu)
  })
})
