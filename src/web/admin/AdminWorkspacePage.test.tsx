import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

const admin: Session = {
  account: { name: 'Admin Person', email: 'admin@example.invalid' },
  workspaces: [],
  canViewAuditLog: true,
  platformAdmin: true,
}

const detail = {
  workspace: { id: 'ws-1', slug: 'westfield', name: 'Westfield' },
  members: [{ accountId: 'acc-owner', name: 'Owner Person', email: 'owner@example.invalid', role: 'owner', joinedAt: '2026-11-01T00:00:00.000Z' }],
  invitations: [{ id: 'inv-1', email: 'pending@example.invalid', role: 'viewer', expiresAt: '2099-01-01T00:00:00.000Z' }],
}

const accounts = {
  accounts: [
    { id: 'acc-owner', name: 'Owner Person', email: 'owner@example.invalid', createdAt: '2026-11-01T00:00:00.000Z', platformAdmin: false, access: 'signed_in' },
    { id: 'acc-sam', name: 'Sam Person', email: 'sam@example.invalid', createdAt: '2026-11-02T00:00:00.000Z', platformAdmin: false, access: 'signed_in' },
    { id: 'acc-gone', name: 'Gone Person', email: 'gone@example.invalid', createdAt: '2026-11-03T00:00:00.000Z', platformAdmin: false, access: 'revoked' },
  ],
  invitations: [],
}

function workspaceApi() {
  return stubApi({
    'GET /v1/admin/workspaces/westfield': () => Response.json(detail),
    'GET /v1/admin/accounts': () => Response.json(accounts),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('one workspace, for a platform admin', () => {
  it('shows its members and pending invitations', async () => {
    workspaceApi()
    renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    expect(await screen.findByRole('heading', { level: 1, name: 'Westfield' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Role for Owner Person' })).toHaveValue('owner')
    expect(screen.getByText('pending@example.invalid')).toBeInTheDocument()
  })

  it('renames it', async () => {
    const api = workspaceApi()
    api.on('PATCH', '/v1/admin/workspaces/westfield', () => Response.json({ workspace: { id: 'ws-1', slug: 'westfield', name: 'Westfield Pty' } }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    const field = await screen.findByRole('textbox', { name: 'Workspace name' })
    await user.clear(field)
    await user.type(field, 'Westfield Pty')
    await user.click(screen.getByRole('button', { name: 'Rename' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Renamed to Westfield Pty.')
    expect(api.sent('PATCH', '/v1/admin/workspaces/westfield').map((request) => request.body)).toEqual([{ name: 'Westfield Pty' }])
  })

  it('adds someone who has signed in as owner, offering only accounts that may sign in and are not members', async () => {
    const api = workspaceApi()
    api.on('PUT', '/v1/admin/workspaces/westfield/members/acc-sam', () => Response.json({ result: 'added', role: 'owner' }, { status: 201 }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    const picker = await screen.findByRole('combobox', { name: 'Account' })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose someone', 'Sam Person (sam@example.invalid)'])
    await user.selectOptions(picker, 'acc-sam')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Sam Person was added as owner.')
    expect(api.sent('PUT', '/v1/admin/workspaces/westfield/members/acc-sam').map((request) => request.body)).toEqual([{ role: 'owner' }])
  })

  it('shows a refused role change as a readable message', async () => {
    const api = workspaceApi()
    api.on('PUT', '/v1/admin/workspaces/westfield/members/acc-owner', () => refusal(409, 'last_owner'))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Role for Owner Person' }), 'editor')

    expect(await screen.findByRole('alert')).toHaveTextContent('A workspace with members must keep an owner.')
  })

  it('says why nobody can be added when the accounts cannot be read', async () => {
    stubApi({
      'GET /v1/admin/workspaces/westfield': () => Response.json(detail),
      'GET /v1/admin/accounts': () => Response.json({ error: 'boom' }, { status: 500 }),
    })
    renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    expect(await screen.findByText(/Could not load the accounts/u)).toBeInTheDocument()
    expect(screen.queryByText(/Everyone who has signed in is already a member/u)).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Account' })).not.toBeInTheDocument()
  })

  it('says so when the session cannot be read again after the admin changes their own role', async () => {
    const own = { ...detail, members: [...detail.members, { accountId: 'acc-admin', name: 'Admin Person', email: 'admin@example.invalid', role: 'viewer', joinedAt: '2026-11-01T00:00:00.000Z' }] }
    const api = stubApi({ 'GET /v1/admin/workspaces/westfield': () => Response.json(own), 'GET /v1/admin/accounts': () => Response.json(accounts) })
    api.on('PUT', '/v1/admin/workspaces/westfield/members/acc-admin', () => Response.json({ result: 'changed', role: 'owner' }))
    const source = fakeSessionSource({ session: admin })
    const { user } = renderApp(source, '/admin/workspaces/westfield')

    const picker = await screen.findByRole('combobox', { name: 'Role for Admin Person' })
    source.getSession.mockImplementation(() => Promise.reject(new Error('the API is down')))
    await user.selectOptions(picker, 'owner')

    expect(await screen.findByRole('alert')).toHaveTextContent('But Lumen could not reload your session: the API is down')
  })

  it('shows an expired invitation as expired', async () => {
    stubApi({
      'GET /v1/admin/workspaces/westfield': () =>
        Response.json({ ...detail, invitations: [{ id: 'inv-2', email: 'late@example.invalid', role: 'viewer', expiresAt: '2020-01-01T00:00:00.000Z' }] }),
      'GET /v1/admin/accounts': () => Response.json(accounts),
    })
    renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    const row = (await screen.findByText('late@example.invalid')).closest('tr')
    expect(within(row as HTMLElement).getByText('Expired')).toBeInTheDocument()
  })

  it('disables every role picker while one role change is pending', async () => {
    const two = { ...detail, members: [...detail.members, { accountId: 'acc-sam', name: 'Sam Person', email: 'sam@example.invalid', role: 'viewer', joinedAt: '2026-11-02T00:00:00.000Z' }] }
    const api = stubApi({ 'GET /v1/admin/workspaces/westfield': () => Response.json(two), 'GET /v1/admin/accounts': () => Response.json(accounts) })
    let answer: (response: Response) => void = () => undefined
    api.on('PUT', '/v1/admin/workspaces/westfield/members/acc-sam', () => new Promise<Response>((resolve) => (answer = resolve)))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Role for Sam Person' }), 'editor')

    const other = screen.getByRole('combobox', { name: 'Role for Owner Person' })
    expect(other).toBeDisabled()
    answer(Response.json({ result: 'changed', role: 'editor' }))
    await waitFor(() => expect(other).not.toBeDisabled())
  })

  it('shows "Page not found" for a workspace the server does not show', async () => {
    stubApi({ 'GET /v1/admin/workspaces/westfield': () => refusal(404, 'not_found'), 'GET /v1/admin/accounts': () => refusal(404, 'not_found') })
    renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })

  it('removes one revision’s content after confirming, and shows the answer with no content', async () => {
    const api = workspaceApi()
    api.on('POST', '/v1/admin/workspaces/westfield/records/rec-1/revisions/2/redact', () => Response.json({ revision: 2, redactedAt: '2026-12-05T10:00:00.000Z' }))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    await user.type(await screen.findByRole('textbox', { name: 'Record id' }), 'rec-1')
    await user.type(screen.getByRole('spinbutton', { name: 'Revision number' }), '2')
    expect(screen.getByRole('button', { name: 'Remove content…' })).toBeDisabled()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Reason' }), 'patient_information')
    await user.click(screen.getByRole('button', { name: 'Remove content…' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Remove this revision’s content?' })).getByRole('button', { name: 'Remove content' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Removed the content of revision 2. Its history now shows it as removed.')
    expect(api.sent('POST', '/v1/admin/workspaces/westfield/records/rec-1/revisions/2/redact').map((request) => request.body)).toEqual([{ reason: 'patient_information' }])
  })

  it('shows a refused removal as a readable message', async () => {
    const api = workspaceApi()
    api.on('POST', '/v1/admin/workspaces/westfield/records/rec-1/revisions/3/redact', () => refusal(409, 'current_revision'))
    const { user } = renderApp(fakeSessionSource({ session: admin }), '/admin/workspaces/westfield')

    await user.type(await screen.findByRole('textbox', { name: 'Record id' }), 'rec-1')
    await user.type(screen.getByRole('spinbutton', { name: 'Revision number' }), '3')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Reason' }), 'secret')
    await user.click(screen.getByRole('button', { name: 'Remove content…' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Remove this revision’s content?' })).getByRole('button', { name: 'Remove content' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Save a change to the record first, then remove this revision.')
  })
})
