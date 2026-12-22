import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { noContent, refusal, stubApi } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'

const session: Session = {
  account: { name: 'Owner Person', email: 'owner@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
  canViewAuditLog: true,
  platformAdmin: false,
}

const members = [
  { accountId: 'acc-owner', name: 'Owner Person', email: 'owner@example.invalid', role: 'owner', joinedAt: '2026-11-01T00:00:00.000Z' },
  { accountId: 'acc-editor', name: 'Editor Person', email: 'editor@example.invalid', role: 'editor', joinedAt: '2026-11-02T00:00:00.000Z' },
]

const future = '2099-01-01T00:00:00.000Z'
const past = '2020-01-01T00:00:00.000Z'

const invitations = [
  { id: 'inv-live', email: 'live@example.invalid', role: 'viewer', expiresAt: future },
  { id: 'inv-old', email: 'old@example.invalid', role: 'editor', expiresAt: past },
]

function tag(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return { id, workspaceId: 'ws-1', name, archived: false, records: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', ...overrides }
}

const tags = [tag('tag-garden', 'Gardening', { records: 3 }), tag('tag-cater', 'Catering'), tag('tag-old', 'Old area', { archived: true, records: 1 })]

function ownerApi() {
  return stubApi({
    'GET /v1/workspaces/alpha/members': () => Response.json({ members }),
    'GET /v1/workspaces/alpha/invitations': () => Response.json({ invitations }),
    'GET /v1/workspaces/alpha/tags': () => Response.json({ tags }),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('workspace settings, for an owner', () => {
  it('is in the rail, and lists members and pending invitations, marking expired ones', async () => {
    ownerApi()
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')

    await user.click(within(await screen.findByRole('navigation', { name: 'Alpha sections' })).getByRole('link', { name: 'Settings' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings for Alpha' })).toBeInTheDocument()
    expect(await screen.findByText('editor@example.invalid')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Role for Editor Person' })).toHaveValue('editor')

    const pending = within(screen.getByRole('region', { name: 'Pending invitations' }))
    expect(await pending.findByText('live@example.invalid')).toBeInTheDocument()
    const expiredRow = pending.getByText('old@example.invalid').closest('tr')
    expect(expiredRow).not.toBeNull()
    expect(within(expiredRow as HTMLElement).getByText('Expired')).toBeInTheDocument()
  })

  it('invites someone, and shows the new invitation', async () => {
    const api = ownerApi()
    const created = { id: 'inv-new', email: 'new@example.invalid', role: 'editor', expiresAt: future }
    api.on('POST', '/v1/workspaces/alpha/invitations', () => {
      api.on('GET', '/v1/workspaces/alpha/invitations', () => Response.json({ invitations: [...invitations, created] }))
      return Response.json({ invitation: created }, { status: 201 })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.type(await screen.findByRole('textbox', { name: 'Email address' }), 'new@example.invalid')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'editor')
    await user.click(screen.getByRole('button', { name: 'Invite' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Invited new@example.invalid as editor.')
    expect(api.sent('POST', '/v1/workspaces/alpha/invitations').map((request) => request.body)).toEqual([{ email: 'new@example.invalid', role: 'editor' }])
    // The list is read again after the change, and shows it.
    const pending = within(screen.getByRole('region', { name: 'Pending invitations' }))
    expect(await pending.findByText('new@example.invalid')).toBeInTheDocument()
  })

  it('shows a refusal as a readable message', async () => {
    const api = ownerApi()
    api.on('PUT', '/v1/workspaces/alpha/members/acc-owner', () => refusal(409, 'last_owner'))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Role for Owner Person' }), 'viewer')

    expect(await screen.findByRole('alert')).toHaveTextContent('A workspace with members must keep an owner.')
  })

  it('changes a role and removes a member after confirming', async () => {
    const api = ownerApi()
    api.on('PUT', '/v1/workspaces/alpha/members/acc-editor', () => noContent())
    api.on('DELETE', '/v1/workspaces/alpha/members/acc-editor', () => noContent())
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Role for Editor Person' }), 'viewer')
    expect(await screen.findByRole('status')).toHaveTextContent('Editor Person is now viewer.')
    expect(api.sent('PUT', '/v1/workspaces/alpha/members/acc-editor').map((request) => request.body)).toEqual([{ role: 'viewer' }])

    await user.click(screen.getByRole('button', { name: 'Remove Editor Person' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove Editor Person?' })
    expect(api.sent('DELETE', '/v1/workspaces/alpha/members/acc-editor')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByText('Editor Person was removed from Alpha.')).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/workspaces/alpha/members/acc-editor')).toHaveLength(1)
  })

  it('resends and cancels a pending invitation', async () => {
    const api = ownerApi()
    api.on('POST', '/v1/workspaces/alpha/invitations/inv-old/resend', () =>
      Response.json({ invitation: { id: 'inv-fresh', email: 'old@example.invalid', role: 'editor', expiresAt: future } }, { status: 201 }),
    )
    api.on('DELETE', '/v1/workspaces/alpha/invitations/inv-live', () => noContent())
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.click(await screen.findByRole('button', { name: 'Resend the invitation to old@example.invalid' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sent a new invitation to old@example.invalid.')

    await user.click(screen.getByRole('button', { name: 'Cancel the invitation to live@example.invalid' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel invitation' }))

    expect(await screen.findByText('Cancelled the invitation to live@example.invalid.')).toBeInTheDocument()
    expect(api.sent('DELETE', '/v1/workspaces/alpha/invitations/inv-live')).toHaveLength(1)
  })
})

describe('workspace settings, when the owner changes their own membership', () => {
  it('reads the session again after an owner steps down', async () => {
    const api = ownerApi()
    api.on('PUT', '/v1/workspaces/alpha/members/acc-owner', () => noContent())
    const source = fakeSessionSource({ session })
    const steppedDown: Session = { ...session, workspaces: [{ ...session.workspaces[0]!, role: 'editor' }, session.workspaces[1]!] }
    const { user } = renderApp(source, '/w/alpha/settings')

    const picker = await screen.findByRole('combobox', { name: 'Role for Owner Person' })
    source.getSession.mockImplementation(() => Promise.resolve({ kind: 'signedIn', session: steppedDown }))
    await user.selectOptions(picker, 'editor')

    expect(await screen.findByText('Only an owner of this workspace can change who is in it.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Invite someone' })).not.toBeInTheDocument()
  })

  it('goes to the first remaining workspace after an owner removes themselves', async () => {
    const api = ownerApi()
    api.on('DELETE', '/v1/workspaces/alpha/members/acc-owner', () => noContent())
    const source = fakeSessionSource({ session })
    const { user, router } = renderApp(source, '/w/alpha/settings')

    await user.click(await screen.findByRole('button', { name: 'Remove Owner Person' }))
    source.getSession.mockImplementation(() => Promise.resolve({ kind: 'signedIn', session: { ...session, workspaces: [session.workspaces[1]!] } }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Handbook in Beta' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/w/beta/handbook')
  })

  it('says so when the session cannot be read again after the change', async () => {
    const api = ownerApi()
    api.on('PUT', '/v1/workspaces/alpha/members/acc-owner', () => noContent())
    const source = fakeSessionSource({ session })
    const { user } = renderApp(source, '/w/alpha/settings')

    const picker = await screen.findByRole('combobox', { name: 'Role for Owner Person' })
    source.getSession.mockImplementation(() => Promise.reject(new Error('the API is down')))
    await user.selectOptions(picker, 'editor')

    expect(await screen.findByRole('alert')).toHaveTextContent('The change was saved, but Lumen could not reload your session: the API is down')
  })
})

describe('workspace settings, while a change is in flight', () => {
  it('sends one resend for a double click, and holds the role picker until its change is answered', async () => {
    const api = ownerApi()
    let answerResend: (response: Response) => void = () => undefined
    api.on('POST', '/v1/workspaces/alpha/invitations/inv-old/resend', () => new Promise<Response>((resolve) => (answerResend = resolve)))
    let answerRole: (response: Response) => void = () => undefined
    api.on('PUT', '/v1/workspaces/alpha/members/acc-editor', () => new Promise<Response>((resolve) => (answerRole = resolve)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    const resend = await screen.findByRole('button', { name: 'Resend the invitation to old@example.invalid' })
    await user.dblClick(resend)
    expect(resend).toBeDisabled()
    expect(api.sent('POST', '/v1/workspaces/alpha/invitations/inv-old/resend')).toHaveLength(1)

    const picker = screen.getByRole('combobox', { name: 'Role for Editor Person' })
    await user.selectOptions(picker, 'viewer')
    expect(picker).toBeDisabled()
    expect(api.sent('PUT', '/v1/workspaces/alpha/members/acc-editor')).toHaveLength(1)

    answerResend(Response.json({ invitation: { id: 'inv-fresh', email: 'old@example.invalid', role: 'editor', expiresAt: future } }, { status: 201 }))
    answerRole(noContent())
    await waitFor(() => expect(picker).not.toBeDisabled())
  })
})

describe('workspace settings, while one member change is pending', () => {
  it('disables every other row’s role picker and Remove button, then enables them again', async () => {
    const api = ownerApi()
    let answer: (response: Response) => void = () => undefined
    api.on('PUT', '/v1/workspaces/alpha/members/acc-editor', () => new Promise<Response>((resolve) => (answer = resolve)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Role for Editor Person' }), 'viewer')

    expect(screen.getByRole('combobox', { name: 'Role for Owner Person' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove Owner Person' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove Editor Person' })).toBeDisabled()

    answer(noContent())
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role for Owner Person' })).not.toBeDisabled())
    expect(screen.getByRole('button', { name: 'Remove Owner Person' })).not.toBeDisabled()
  })

  it('disables every Resend while one resend is pending', async () => {
    const api = ownerApi()
    let answer: (response: Response) => void = () => undefined
    api.on('POST', '/v1/workspaces/alpha/invitations/inv-old/resend', () => new Promise<Response>((resolve) => (answer = resolve)))
    const { user } = renderApp(fakeSessionSource({ session }), '/w/alpha/settings')

    await user.click(await screen.findByRole('button', { name: 'Resend the invitation to old@example.invalid' }))

    const other = screen.getByRole('button', { name: 'Resend the invitation to live@example.invalid' })
    expect(other).toBeDisabled()
    answer(Response.json({ invitation: { id: 'inv-fresh', email: 'old@example.invalid', role: 'editor', expiresAt: future } }, { status: 201 }))
    await waitFor(() => expect(other).not.toBeDisabled())
  })
})

describe('workspace settings, for a viewer', () => {
  it('shows the members read-only, and never asks for invitations', async () => {
    const api = stubApi({
      'GET /v1/workspaces/beta/members': () => Response.json({ members }),
      'GET /v1/workspaces/beta/tags': () => Response.json({ tags }),
    })
    renderApp(fakeSessionSource({ session }), '/w/beta/settings')

    expect(await screen.findByText('Editor Person')).toBeInTheDocument()
    expect(screen.getByText('Only an owner of this workspace can change who is in it.')).toBeInTheDocument()
    // The page offers no role pickers. The shell's search box is a combobox too, so look in the page only.
    expect(within(screen.getByRole('main')).queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Remove/u })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Invite someone' })).not.toBeInTheDocument()
    expect(api.sent('GET', '/v1/workspaces/beta/invitations')).toHaveLength(0)
  })

  it('shows the tags read-only, with no way to change them', async () => {
    stubApi({
      'GET /v1/workspaces/beta/members': () => Response.json({ members }),
      'GET /v1/workspaces/beta/tags': () => Response.json({ tags }),
    })
    renderApp(fakeSessionSource({ session }), '/w/beta/settings')

    const panel = within(await screen.findByRole('region', { name: 'Tags' }))
    expect(await panel.findByText('Gardening')).toBeInTheDocument()
    expect(panel.getByText(/Only an editor or owner of this workspace can change this list\./u)).toBeInTheDocument()
    expect(panel.queryByRole('textbox')).toBeNull()
    expect(panel.queryByRole('button')).toBeNull()
  })
})

describe('workspace tags, for an editor', () => {
  const editorSession: Session = { ...session, workspaces: [{ ...session.workspaces[0]!, role: 'editor' }, session.workspaces[1]!] }

  function editorApi() {
    return stubApi({
      'GET /v1/workspaces/alpha/members': () => Response.json({ members }),
      'GET /v1/workspaces/alpha/tags': () => Response.json({ tags }),
    })
  }

  it('lists the tags with how many records carry each, marks archived ones, and offers delete only for unused ones', async () => {
    editorApi()
    renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')

    const panel = within(await screen.findByRole('region', { name: 'Tags' }))
    const gardeningRow = (await panel.findByText('Gardening')).closest('tr') as HTMLElement
    expect(within(gardeningRow).getByText('3')).toBeInTheDocument()
    expect(within(gardeningRow).queryByRole('button', { name: 'Delete Gardening' })).toBeNull()
    expect(within(panel.getByText('Catering').closest('tr') as HTMLElement).getByRole('button', { name: 'Delete Catering' })).toBeInTheDocument()
    const oldRow = panel.getByText('Old area').closest('tr') as HTMLElement
    expect(within(oldRow).getByText('Archived')).toBeInTheDocument()
    expect(within(oldRow).getByRole('button', { name: 'Restore Old area' })).toBeInTheDocument()
    // Owners only: an editor manages tags, not members.
    expect(screen.queryByRole('heading', { name: 'Invite someone' })).toBeNull()
  })

  it('adds, renames, archives and deletes a tag, reading the list again after each', async () => {
    const api = editorApi()
    api.on('POST', '/v1/workspaces/alpha/tags', () => Response.json({ tag: tag('tag-new', 'Archives') }, { status: 201 }))
    api.on('PATCH', '/v1/workspaces/alpha/tags/tag-cater', () => Response.json({ tag: tag('tag-cater', 'Technology') }))
    api.on('POST', '/v1/workspaces/alpha/tags/tag-garden/archive', () => Response.json({ tag: tag('tag-garden', 'Gardening', { archived: true, records: 3 }) }))
    api.on('DELETE', '/v1/workspaces/alpha/tags/tag-cater', () => noContent())
    const { user } = renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')
    const panel = within(await screen.findByRole('region', { name: 'Tags' }))

    await user.type(await panel.findByRole('textbox', { name: 'New tag' }), 'Archives')
    await user.click(panel.getByRole('button', { name: 'Add tag' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Added the tag Archives.')
    expect(api.sent('POST', '/v1/workspaces/alpha/tags').map((request) => request.body)).toEqual([{ name: 'Archives' }])
    expect(panel.getByRole('textbox', { name: 'New tag' })).toHaveValue('')

    await user.click(panel.getByRole('button', { name: 'Rename Catering' }))
    const name = panel.getByRole('textbox', { name: 'New name for Catering' })
    await user.clear(name)
    await user.type(name, 'Technology')
    await user.click(panel.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Renamed Catering to Technology.')).toBeInTheDocument()
    expect(api.sent('PATCH', '/v1/workspaces/alpha/tags/tag-cater').map((request) => request.body)).toEqual([{ name: 'Technology' }])

    await user.click(panel.getByRole('button', { name: 'Archive Gardening' }))
    expect(await screen.findByText('Archived the tag Gardening.')).toBeInTheDocument()

    await user.click(panel.getByRole('button', { name: 'Delete Catering' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete the tag Catering?' })
    expect(api.sent('DELETE', '/v1/workspaces/alpha/tags/tag-cater')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Deleted the tag Catering.')).toBeInTheDocument()

    // Read once on opening, then once after each of the four changes.
    await waitFor(() => expect(api.sent('GET', '/v1/workspaces/alpha/tags').length).toBeGreaterThanOrEqual(5))
  })

  it('holds every row’s controls while a delete is in flight', async () => {
    const api = editorApi()
    let answer: (response: Response) => void = () => undefined
    api.on('DELETE', '/v1/workspaces/alpha/tags/tag-cater', () => new Promise<Response>((resolve) => (answer = resolve)))
    const { user } = renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')

    await user.click(await screen.findByRole('button', { name: 'Delete Catering' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete the tag Catering?' })).getByRole('button', { name: 'Delete' }))

    // The open dialog hides the page from the accessibility tree, so look past it.
    const archiveGardening = screen.getByRole('button', { name: 'Archive Gardening', hidden: true })
    await waitFor(() => expect(archiveGardening).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Rename Gardening', hidden: true })).toBeDisabled()

    answer(noContent())
    expect(await screen.findByText('Deleted the tag Catering.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Archive Gardening' })).not.toBeDisabled())
  })

  it('starts a rename from the name the list shows now, after it was read again', async () => {
    const api = editorApi()
    api.on('POST', '/v1/workspaces/alpha/tags/tag-garden/archive', () => {
      // Someone else renamed Catering meanwhile: the list read after this change shows it.
      api.on('GET', '/v1/workspaces/alpha/tags', () =>
        Response.json({ tags: [tag('tag-cater', 'Catering services'), tag('tag-garden', 'Gardening', { archived: true, records: 3 }), tag('tag-old', 'Old area', { archived: true, records: 1 })] }),
      )
      return Response.json({ tag: tag('tag-garden', 'Gardening', { archived: true, records: 3 }) })
    })
    const { user } = renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')
    const panel = within(await screen.findByRole('region', { name: 'Tags' }))

    await user.click(await panel.findByRole('button', { name: 'Archive Gardening' }))
    await user.click(await panel.findByRole('button', { name: 'Rename Catering services' }))

    expect(panel.getByRole('textbox', { name: 'New name for Catering services' })).toHaveValue('Catering services')
  })

  it('shows a refusal in the tag’s own words', async () => {
    const api = editorApi()
    api.on('POST', '/v1/workspaces/alpha/tags', () => refusal(409, 'tag_name_taken'))
    const { user } = renderApp(fakeSessionSource({ session: editorSession }), '/w/alpha/settings')

    await user.type(await screen.findByRole('textbox', { name: 'New tag' }), 'gardening')
    await user.click(screen.getByRole('button', { name: 'Add tag' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('This workspace already has a tag with that name.')
  })
})
