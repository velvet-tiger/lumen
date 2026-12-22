import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { noContent, refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { browserNavigation } from './browserNavigation.ts'

/** VEL-550: the consent page an MCP client sends a person to, and the connected apps page. */

const session: Session = {
  account: { name: 'Sam Person', email: 'sam@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'editor' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

const SIGNED_QUERY = 'client_id=abc&scope=lumen%3Aread+lumen%3Awrite&sig=signed'

function consentApi(requestedAccess: 'read' | 'write' = 'write') {
  return stubApi({
    'GET /v1/oauth/consent': () =>
      Response.json({
        client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
        requestedAccess,
        workspaces: session.workspaces,
        existingConnections: [],
      }),
    'POST /v1/oauth/consent/approve': () => Response.json({ redirectUrl: 'https://claude.ai/callback?code=c&state=s&iss=x' }),
    'POST /v1/oauth/consent/deny': () => Response.json({ redirectUrl: 'https://claude.ai/callback?error=access_denied' }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the consent page', () => {
  it('shows the client’s host, sends the signed query, and approves the ticked workspaces with the chosen access', async () => {
    const api = consentApi()
    const assign = vi.spyOn(browserNavigation, 'assign').mockImplementation(() => undefined)
    const { user } = renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))
    expect(form.getByText('claude.ai')).toBeInTheDocument()
    expect(api.sent('GET', '/v1/oauth/consent')[0]?.query).toBe(`query=${encodeURIComponent(SIGNED_QUERY)}`)

    await user.click(form.getByRole('checkbox', { name: /Beta/u }))
    await user.click(form.getByRole('radio', { name: 'Read and write' }))
    await user.click(form.getByRole('button', { name: 'Allow' }))

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/callback?code=c&state=s&iss=x'))
    expect(api.sent('POST', '/v1/oauth/consent/approve')[0]?.body).toEqual({ oauthQuery: SIGNED_QUERY, workspaceIds: ['ws-2'], access: 'write' })
  })

  it('asks for a workspace before allowing', async () => {
    const api = consentApi()
    const { user } = renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))
    await user.click(form.getByRole('button', { name: 'Allow' }))

    expect(await form.findByRole('alert')).toHaveTextContent('Choose at least one workspace.')
    expect(api.sent('POST', '/v1/oauth/consent/approve')).toHaveLength(0)
  })

  it('offers read only when the app asked to read', async () => {
    consentApi('read')
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))

    expect(form.getByRole('radio', { name: 'Read' })).toBeChecked()
    expect(form.queryByRole('radio', { name: 'Read and write' })).toBeNull()
  })

  it('denies and sends the browser back to the app', async () => {
    const api = consentApi()
    const assign = vi.spyOn(browserNavigation, 'assign').mockImplementation(() => undefined)
    const { user } = renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))
    await user.click(form.getByRole('button', { name: 'Deny' }))

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/callback?error=access_denied'))
    expect(api.sent('POST', '/v1/oauth/consent/deny')[0]?.body).toEqual({ oauthQuery: SIGNED_QUERY })
  })

  it('says so when the request has expired', async () => {
    stubApi({ 'GET /v1/oauth/consent': () => refusal(400, 'request_expired') })
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    expect(await screen.findByRole('alert')).toHaveTextContent('This request has expired or was changed.')
  })

  it('signs a signed-out person in with the signed query, so Google sends them back here', async () => {
    const source = fakeSessionSource({ signedOut: true })
    const { user } = renderApp(source, `/connect?${SIGNED_QUERY}`)

    await user.click(await screen.findByRole('button', { name: /sign in/iu }))

    expect(source.signIn).toHaveBeenCalledWith(SIGNED_QUERY)
  })
})

describe('the consent page with earlier connections (VEL-550 owner decision 2026-12-01)', () => {
  it('lists the person’s live connections to the app, says approving adds one, and links to Connected apps', async () => {
    const api = consentApi()
    api.on('GET', '/v1/oauth/consent', () =>
      Response.json({
        client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
        requestedAccess: 'write',
        workspaces: session.workspaces,
        existingConnections: [
          {
            id: 'conn-read',
            client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
            access: 'read',
            workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha' }],
            createdAt: '2026-11-01T00:00:00.000Z',
            lastUsedAt: null,
            status: 'live',
          },
        ],
      }),
    )
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const section = within(await screen.findByRole('region', { name: 'You have already connected this app' }))
    expect(section.getByText(/Approving adds a new connection\. It does not change this one/u)).toBeInTheDocument()
    // Named by host, as the heading does, not by the name the client gave itself.
    expect(section.getByText(/^claude\.ai \(Read: Alpha\), connected .*, last used never\.$/u)).toBeInTheDocument()

    // A new tab, so the consent flow is not lost.
    const link = section.getByRole('link', { name: 'Revoke an earlier connection on Connected apps (opens in a new tab)' })
    expect(link).toHaveAttribute('href', '/account/connected-apps')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('says "these 2" for two earlier connections, and tells identical ones apart', async () => {
    const api = consentApi()
    const earlier = {
      client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
      access: 'read',
      workspaces: [],
      lastUsedAt: null,
      status: 'live',
    }
    api.on('GET', '/v1/oauth/consent', () =>
      Response.json({
        client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
        requestedAccess: 'write',
        workspaces: session.workspaces,
        existingConnections: [
          { ...earlier, id: 'one', createdAt: '2026-11-01T10:00:41.000Z' },
          { ...earlier, id: 'two', createdAt: '2026-11-01T10:00:07.000Z' },
        ],
      }),
    )
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const section = within(await screen.findByRole('region', { name: 'You have already connected this app' }))
    expect(section.getByText(/It does not change these 2,/u)).toBeInTheDocument()
    const items = section.getAllByRole('listitem').map((item) => item.textContent ?? '')
    expect(items).toHaveLength(2)
    expect(items.every((text) => text.startsWith('claude.ai (Read: no workspaces), connected ') && text.endsWith(', last used never.'))).toBe(true)
    expect(new Set(items).size).toBe(2)
  })

  it('shows nothing about earlier connections when there are none', async () => {
    consentApi()
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    await screen.findByRole('form', { name: 'Approve the app' })

    expect(screen.queryByRole('region', { name: 'You have already connected this app' })).toBeNull()
  })
})

describe('the consent page, refusals and edge states (VEL-550 fix round 1)', () => {
  it('says there is nothing to connect when the person has no workspace, and offers no Allow', async () => {
    stubApi({
      'GET /v1/oauth/consent': () =>
        Response.json({ client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null }, requestedAccess: 'read', workspaces: [], existingConnections: [] }),
    })
    renderApp(fakeSessionSource({ session: { ...session, workspaces: [] } }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))

    expect(form.getByText(/not a member of any workspace/u)).toBeInTheDocument()
    expect(form.getByRole('button', { name: 'Allow' })).toBeDisabled()
  })

  it('shows why, and stays on the page, when Lumen refuses after Allow', async () => {
    const api = consentApi()
    api.on('POST', '/v1/oauth/consent/approve', () => refusal(400, 'consent_refused'))
    const assign = vi.spyOn(browserNavigation, 'assign').mockImplementation(() => undefined)
    const { user } = renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    const form = within(await screen.findByRole('form', { name: 'Approve the app' }))
    await user.click(form.getByRole('checkbox', { name: /Alpha/u }))
    await user.click(form.getByRole('button', { name: 'Allow' }))

    expect(await form.findByRole('alert')).toHaveTextContent('Lumen could not finish connecting the app. Nothing was changed.')
    expect(assign).not.toHaveBeenCalled()
  })

  it.each([
    ['no_lumen_access', 'The app did not ask for access to Lumen'],
    ['wrong_resource', 'did not ask for Lumen’s MCP address'],
    ['unsupported_prompt', 'asked you to sign in again'],
    ['rate_limited', 'Too many requests'],
    ['too_large', 'too large'],
  ])('gives %s its own message', async (code, text) => {
    stubApi({ 'GET /v1/oauth/consent': () => refusal(400, code) })
    renderApp(fakeSessionSource({ session }), `/connect?${SIGNED_QUERY}`)

    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('after a refused sign-in, shows the reason on /connect and signs in again with the signed query, less the error', async () => {
    const source = fakeSessionSource({ signedOut: true })
    const { user } = renderApp(source, `/connect?${SIGNED_QUERY}&error=not_invited`)

    await user.click(await screen.findByRole('button', { name: /sign in/iu }))

    expect(source.signIn).toHaveBeenCalledWith(SIGNED_QUERY)
  })
})

describe('the connected apps page', () => {
  const connection = {
    id: 'conn-1',
    client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
    access: 'read',
    workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha' }],
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    status: 'live',
  }

  it('lists the apps and revokes one after confirming', async () => {
    const api = stubApi({
      'GET /v1/oauth/connections': () => Response.json({ connections: [connection] }),
      'DELETE /v1/oauth/connections/conn-1': () => noContent(),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/account/connected-apps')

    const row = (await screen.findByText('Claude')).closest('tr') as HTMLElement
    expect(within(row).getByText('claude.ai')).toBeInTheDocument()
    expect(within(row).getByText('Alpha')).toBeInTheDocument()

    api.on('GET', '/v1/oauth/connections', () => Response.json({ connections: [] }))
    await user.click(within(row).getByRole('button', { name: /^Revoke Claude \(Read: Alpha\), connected /u }))
    await user.click(await screen.findByRole('button', { name: 'Revoke' }))

    expect(await screen.findByText(/^Revoked Claude \(Read: Alpha\), connected .*\.$/u)).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/oauth/connections/conn-1')).toHaveLength(1)
    expect(await screen.findByText('You have not connected any apps.')).toBeInTheDocument()
  })
})

describe('several connections to one app (VEL-550 owner decision 2)', () => {
  it('lists each with its own access, workspaces and times, and revokes only the one chosen', async () => {
    const readOne = {
      id: 'conn-read',
      client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
      access: 'read',
      workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha' }],
      createdAt: '2026-11-01T00:00:00.000Z',
      lastUsedAt: '2026-11-02T00:00:00.000Z',
      status: 'live',
    }
    const writeOne = { ...readOne, id: 'conn-write', access: 'write', workspaces: [{ id: 'ws-2', slug: 'beta', name: 'Beta' }], createdAt: '2026-11-05T00:00:00.000Z', lastUsedAt: null }
    const api = stubApi({
      'GET /v1/oauth/connections': () => Response.json({ connections: [writeOne, readOne] }),
      'DELETE /v1/oauth/connections/conn-write': () => noContent(),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/account/connected-apps')

    const rows = (await screen.findAllByText('Claude')).map((cell) => cell.closest('tr') as HTMLElement)
    expect(rows).toHaveLength(2)
    expect(within(rows[0] as HTMLElement).getByText('Read and write')).toBeInTheDocument()
    expect(within(rows[0] as HTMLElement).getByText('Beta')).toBeInTheDocument()
    expect(within(rows[1] as HTMLElement).getByText('Read')).toBeInTheDocument()
    expect(within(rows[1] as HTMLElement).getByText('Alpha')).toBeInTheDocument()

    const revokeButtons = screen.getAllByRole('button', { name: /^Revoke Claude \((Read: Alpha|Read and write: Beta)\), connected /u })
    expect(new Set(revokeButtons.map((button) => button.getAttribute('aria-label'))).size).toBe(2)
    await user.click(revokeButtons[0] as HTMLElement)
    // The confirm dialog names the chosen connection: its access and when it was made.
    expect(await screen.findByRole('dialog', { name: /^Revoke Claude \(Read and write: Beta\), connected .*\?$/u })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Revoke' }))

    expect(await screen.findByText(/^Revoked Claude \(Read and write: Beta\), connected .*\. Your other connection to Claude still works\.$/u)).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/oauth/connections/conn-write')).toHaveLength(1)
    expect(api.sent('DELETE', '/v1/oauth/connections/conn-read')).toHaveLength(0)
  })
})

describe('two connections that look alike (VEL-550)', () => {
  it('gives each its own label and dialog title, to the second when made in the same minute', async () => {
    const base = {
      client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
      access: 'write',
      workspaces: [
        { id: 'ws-1', slug: 'alpha', name: 'Alpha' },
        { id: 'ws-2', slug: 'beta', name: 'Beta' },
      ],
      lastUsedAt: null,
      status: 'live',
    }
    stubApi({
      'GET /v1/oauth/connections': () =>
        Response.json({ connections: [{ ...base, id: 'later', createdAt: '2026-11-01T10:00:41.000Z' }, { ...base, id: 'earlier', createdAt: '2026-11-01T10:00:07.000Z' }] }),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/account/connected-apps')

    const buttons = await screen.findAllByRole('button', { name: /^Revoke Claude \(Read and write: Alpha, Beta\), connected /u })
    const labels = buttons.map((button) => button.getAttribute('aria-label') ?? '')
    expect(new Set(labels).size).toBe(2)

    await user.click(buttons[1] as HTMLElement)
    expect(await screen.findByRole('dialog', { name: `${labels[1] ?? ''}?` })).toBeInTheDocument()
  })
})

describe('an ended connection (VEL-550)', () => {
  it('shows Ended after live ones, and can still be revoked to remove it', async () => {
    const base = { client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null }, access: 'read', workspaces: [], createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null }
    stubApi({
      'GET /v1/oauth/connections': () => Response.json({ connections: [{ ...base, id: 'live-1', status: 'live' }, { ...base, id: 'ended-1', status: 'ended' }] }),
      'DELETE /v1/oauth/connections/ended-1': () => noContent(),
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/account/connected-apps')

    const rows = (await screen.findAllByText('Claude')).map((cell) => cell.closest('tr') as HTMLElement)
    expect(within(rows[0] as HTMLElement).getByText('Live')).toBeInTheDocument()
    expect(within(rows[1] as HTMLElement).getByText('Ended')).toBeInTheDocument()

    await user.click(within(rows[1] as HTMLElement).getByRole('button', { name: /^Revoke Claude/u }))
    expect(await screen.findByText(/already ended/u)).toBeInTheDocument()
  })
})

describe('a malformed /connect address (VEL-550 fix round 2)', () => {
  it('shows the expired-request message instead of failing', async () => {
    const api = stubApi({})
    renderApp(fakeSessionSource({ session }), '/connect?client_id=abc&%E0%A4%A=bad')

    expect(await screen.findByRole('alert')).toHaveTextContent('This request has expired or was changed.')
    expect(api.requests).toHaveLength(0)
  })
})
