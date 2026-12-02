import { act, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { brand } from '../../instance/brand.ts'
import type { Session, SessionLookup } from '../session/session.ts'
import { noContent, refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

const newcomer: Session = {
  account: { name: 'New Person', email: 'new@example.invalid' },
  workspaces: [],
  canViewAuditLog: false,
  platformAdmin: false,
}

const joined: Session = { ...newcomer, workspaces: [{ id: 'ws-1', slug: 'westfield', name: 'Westfield', role: 'editor' }] }

const invitation = {
  id: 'inv-1',
  role: 'editor',
  expiresAt: '2099-01-01T00:00:00.000Z',
  workspace: { id: 'ws-1', slug: 'westfield', name: 'Westfield' },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('invitations for the person invited', () => {
  it('are on the no-workspaces page, and accepting one opens the workspace', async () => {
    const api = stubApi({
      'GET /v1/invitations': () => Response.json({ invitations: [invitation] }),
      'POST /v1/invitations/inv-1/accept': () => Response.json({ workspace: { ...invitation.workspace, role: 'editor' } }),
    })
    const source = fakeSessionSource({ session: newcomer })
    const { user, router } = renderApp(source, '/')

    expect(await screen.findByRole('heading', { name: 'You are not in any workspace yet' })).toBeInTheDocument()
    expect(await screen.findByText('Westfield')).toBeInTheDocument()

    // The session read after accepting has the new workspace in it.
    source.getSession.mockImplementation(() => Promise.resolve({ kind: 'signedIn', session: joined }))
    await user.click(screen.getByRole('button', { name: 'Accept the invitation to Westfield' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Westfield' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/westfield/handbook')
    expect(api.sent('POST', '/v1/invitations/inv-1/accept')).toHaveLength(1)
  })

  it('declines one, and reads the list again', async () => {
    let answered = [invitation]
    const api = stubApi({
      'GET /v1/invitations': () => Response.json({ invitations: answered }),
      'POST /v1/invitations/inv-1/decline': () => {
        answered = []
        return noContent()
      },
    })
    const { user } = renderApp(fakeSessionSource({ session: newcomer }), '/')

    await user.click(await screen.findByRole('button', { name: 'Decline the invitation to Westfield' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Declined the invitation to Westfield.')
    expect(await screen.findByText('You have no invitations waiting.')).toBeInTheDocument()
    expect(api.sent('POST', '/v1/invitations/inv-1/decline')).toHaveLength(1)
  })

  it('shows a refusal as a readable message, and reads the list again', async () => {
    let answered = [invitation]
    stubApi({
      'GET /v1/invitations': () => Response.json({ invitations: answered }),
      'POST /v1/invitations/inv-1/accept': () => {
        // Cancelled by the owner meanwhile.
        answered = []
        return refusal(404, 'not_found')
      },
    })
    const { user } = renderApp(fakeSessionSource({ session: newcomer }), '/')

    await user.click(await screen.findByRole('button', { name: 'Accept the invitation to Westfield' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Lumen could not find that.')
    expect(await screen.findByText('You have no invitations waiting.')).toBeInTheDocument()
  })

  it('says so when the session cannot be read again after accepting', async () => {
    stubApi({
      'GET /v1/invitations': () => Response.json({ invitations: [invitation] }),
      'POST /v1/invitations/inv-1/accept': () => Response.json({ workspace: { ...invitation.workspace, role: 'editor' } }),
    })
    const source = fakeSessionSource({ session: newcomer })
    const { user } = renderApp(source, '/')

    const accept = await screen.findByRole('button', { name: 'Accept the invitation to Westfield' })
    source.getSession.mockImplementation(() => Promise.reject(new Error('the API is down')))
    await user.click(accept)

    expect(await screen.findByRole('alert')).toHaveTextContent('You joined Westfield, but Lumen could not reload your session: the API is down')
    expect(screen.getByRole('heading', { name: 'You are not in any workspace yet' })).toBeInTheDocument()
  })

  it('stays signed out when the session read after accepting answers after sign-out', async () => {
    stubApi({
      'GET /v1/invitations': () => Response.json({ invitations: [invitation] }),
      'POST /v1/invitations/inv-1/accept': () => Response.json({ workspace: { ...invitation.workspace, role: 'editor' } }),
    })
    const source = fakeSessionSource({ session: newcomer })
    const { user } = renderApp(source, '/')

    const accept = await screen.findByRole('button', { name: 'Accept the invitation to Westfield' })
    const readsBefore = source.getSession.mock.calls.length
    let answerRefresh: (lookup: SessionLookup) => void = () => undefined
    source.getSession.mockImplementation(
      () =>
        new Promise<SessionLookup>((resolve) => {
          answerRefresh = resolve
        }),
    )
    await user.click(accept)
    await vi.waitFor(() => expect(source.getSession.mock.calls.length).toBeGreaterThan(readsBefore))

    // The refresh is still unanswered when the person signs out.
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'You have signed out' })).toBeInTheDocument()

    await act(async () => {
      answerRefresh({ kind: 'signedIn', session: joined })
      await Promise.resolve()
    })

    expect(screen.getByRole('heading', { level: 1, name: 'You have signed out' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Handbook in Westfield' })).not.toBeInTheDocument()
  })

  it('are reachable from the account menu', async () => {
    stubApi({ 'GET /v1/invitations': () => Response.json({ invitations: [] }) })
    const { user } = renderApp(fakeSessionSource({ session: joined }), '/w/westfield/handbook')

    await user.click(await screen.findByRole('button', { name: 'Account menu for New Person' }))
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Your invitations' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Invitations' })).toBeInTheDocument()
    expect(await screen.findByText('You have no invitations waiting.')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Westfield sections' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: `Back to ${brand.name}` })).not.toBeInTheDocument()

    await user.click(within(screen.getByRole('navigation', { name: 'Westfield sections' })).getByRole('link', { name: 'Handbook' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Westfield' })).toBeInTheDocument()
  })
})
