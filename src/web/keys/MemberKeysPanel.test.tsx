import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { stubApi } from '../testing/fakeApi.ts'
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

const memberKeys = [
  {
    id: 'key-member',
    accountId: 'acc-editor',
    personName: 'Editor Person',
    name: 'Nightly import',
    role: 'editor',
    status: 'active',
    display: 'lum_…c3d4',
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    firstUsedAt: null,
  },
]

/** The Settings screen's reads, plus the members' key routes. */
function settingsApi(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json({ members: [] }),
    'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations: [] }),
    'GET /v1/workspaces/alpha/tags': () => Response.json({ tags: [] }),
    'GET /v1/workspaces/alpha/api-keys': () => Response.json({ keys: memberKeys }),
    ...extra,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('members’ API keys in workspace settings, for an owner', () => {
  it('lists the members’ keys with the member’s name, and revokes one after asking', async () => {
    const api = settingsApi({
      'POST /v1/workspaces/alpha/api-keys/key-member/revoke': () =>
        Response.json({ key: { ...memberKeys[0], status: 'revoked' } }),
    })
    const { user } = renderApp(fakeSessionSource({ session: ownerSession }), '/w/alpha/settings')

    const panel = within(await screen.findByRole('region', { name: "Members' API keys" }))
    expect(await panel.findByText('Editor Person')).toBeInTheDocument()
    expect(panel.getByText('Nightly import')).toBeInTheDocument()

    await user.click(panel.getByRole('button', { name: 'Revoke Nightly import of Editor Person' }))
    const dialog = await screen.findByRole('dialog', { name: "Revoke Editor Person's key Nightly import?" })
    expect(api.sent('POST', '/v1/workspaces/alpha/api-keys/key-member/revoke')).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText("Revoked Editor Person's key Nightly import.")).toBeInTheDocument()
    expect(api.sent('POST', '/v1/workspaces/alpha/api-keys/key-member/revoke')).toHaveLength(1)
  })

  it('is not shown to an editor', async () => {
    settingsApi()
    renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')

    expect(await screen.findByRole('region', { name: 'Tags' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: "Members' API keys" })).toBeNull()
  })
})
