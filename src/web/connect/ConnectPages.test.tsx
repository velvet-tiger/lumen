import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { noContent, refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { browserNavigation } from './browserNavigation.ts'

/** LIT-44: the consent page an MCP client sends a person to, and the connected apps page. */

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
    stubApi({ 'GET /v1/oauth/consent': () => refusal(400, 'invalid_request') })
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

describe('the connected apps page', () => {
  const connection = {
    id: 'conn-1',
    client: { clientId: 'abc', name: 'Claude', host: 'claude.ai', logoUri: null },
    access: 'read',
    workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha' }],
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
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
    await user.click(within(row).getByRole('button', { name: 'Revoke Claude' }))
    await user.click(await screen.findByRole('button', { name: 'Revoke' }))

    expect(await screen.findByText('Revoked Claude.')).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/oauth/connections/conn-1')).toHaveLength(1)
    expect(await screen.findByText('You have not connected any apps.')).toBeInTheDocument()
  })
})
