import { act, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../session/session.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { AUDIT_API_URL } from './auditLog.ts'

const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' }],
  canViewAuditLog: true,
  platformAdmin: false,
}

function entry(id: string, action: string) {
  return {
    id,
    occurredAt: '2026-11-28T09:00:00.000Z',
    action,
    actor: { kind: 'account', accountId: 'acc-1', credentialId: null, email: 'owner@example.invalid' },
    surface: 'ui',
    workspace: { id: 'ws-1', slug: 'alpha' },
    target: { type: 'account', id: 'acc-2' },
    details: { from: 'viewer', to: 'editor' },
    clientReportedIp: '203.0.113.7',
  }
}

/**
 * Answers /v1/audit by URL, and records the URLs asked for. Keyed by URL
 * rather than call order, because StrictMode runs the page's effect twice.
 */
function stubAuditApi(respond: (url: string) => Response | Promise<Response>): { readonly urls: string[] } {
  const urls: string[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : input.toString()
      urls.push(url)

      return url.startsWith(AUDIT_API_URL) ? Promise.resolve(respond(url)) : Promise.reject(new Error(`Unexpected request in a test: ${url}`))
    }),
  )

  return { urls }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the audit log page', () => {
  it('is offered in the account menu only when the session allows it', async () => {
    const allowed = renderApp(fakeSessionSource({ session }), '/w/alpha/handbook')
    await allowed.user.click(await screen.findByRole('button', { name: 'Account menu for Test Person' }))

    expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Audit log' })).toHaveAttribute('href', '/audit')
    allowed.unmount()

    const refused = renderApp(fakeSessionSource({ session: { ...session, canViewAuditLog: false } }), '/w/alpha/handbook')
    await refused.user.click(await screen.findByRole('button', { name: 'Account menu for Test Person' }))

    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Audit log' })).not.toBeInTheDocument()
  })

  it('lists the entries, newest first, and loads older ones on request', async () => {
    const { urls } = stubAuditApi((url) =>
      url.includes('cursor=next-page')
        ? Response.json({ entries: [entry('e-1', 'workspace.member_added')], nextCursor: null })
        : Response.json({ entries: [entry('e-2', 'workspace.member_role_changed')], nextCursor: 'next-page' }),
    )
    const { user } = renderApp(fakeSessionSource({ session }), '/audit')

    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeInTheDocument()
    expect(await screen.findByText('workspace.member_role_changed')).toBeInTheDocument()
    expect(screen.getByText('owner@example.invalid')).toBeInTheDocument()
    expect(screen.getByText('from: viewer, to: editor')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Client-reported IP' })).toBeInTheDocument()
    expect(screen.getByText('203.0.113.7')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Load older entries' }))

    expect(await screen.findByText('workspace.member_added')).toBeInTheDocument()
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Load older entries' })).not.toBeInTheDocument()
    expect(urls.at(-1)).toBe(`${AUDIT_API_URL}?cursor=next-page`)
  })

  it('says which extension made a change, what it calls the change, and to which item (VEL-762)', async () => {
    const changed = (id: string, item: string) => ({ ...entry(id, 'extension.changed'), target: { type: 'extension_item', id: item }, details: { extension: 'rota', action: 'shift_added' } })
    stubAuditApi(() => Response.json({ entries: [changed('e-3', 'shift-1'), changed('e-4', 'shift-2')], nextCursor: null }))
    renderApp(fakeSessionSource({ session }), '/audit')

    expect(await screen.findAllByText('extension.changed')).toHaveLength(2)
    expect(screen.getByText('extension: rota, action: shift_added, item: shift-1')).toBeInTheDocument()
    expect(screen.getByText('extension: rota, action: shift_added, item: shift-2')).toBeInTheDocument()
  })

  it('asks for one workspace when one is picked', async () => {
    const { urls } = stubAuditApi(() => Response.json({ entries: [], nextCursor: null }))
    const { user } = renderApp(fakeSessionSource({ session }), '/audit')

    expect(await screen.findByText('No entries yet.')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace' }), 'alpha')

    expect(await screen.findByText('No entries yet.')).toBeInTheDocument()
    expect(urls).toContain(`${AUDIT_API_URL}?workspace=alpha`)
  })

  it('offers only the workspaces the person owns as filters', async () => {
    stubAuditApi(() => Response.json({ entries: [], nextCursor: null }))
    const mixed: Session = {
      ...session,
      workspaces: [
        { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' },
        { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'editor' },
      ],
    }
    renderApp(fakeSessionSource({ session: mixed }), '/audit')

    const filter = await screen.findByRole('combobox', { name: 'Workspace' })

    expect(within(filter).getAllByRole('option').map((option) => option.textContent)).toEqual(['All entries you can see', 'Alpha'])
  })

  it('offers no filter to someone who owns no workspace and is not a platform admin', async () => {
    stubAuditApi(() => Response.json({ entries: [entry('e-1', 'auth.signed_in')], nextCursor: null }))
    renderApp(fakeSessionSource({ session: { ...session, workspaces: [] } }), '/audit')

    expect(await screen.findByText('auth.signed_in')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Workspace' })).not.toBeInTheDocument()
  })

  it('offers a platform admin every workspace as a filter', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : input.toString()
        urls.push(url)

        if (url === '/v1/admin/workspaces') {
          return Promise.resolve(
            Response.json({ workspaces: [{ id: 'ws-9', slug: 'gamma', name: 'Gamma', memberCount: 0, createdAt: '2026-11-01T00:00:00.000Z' }] }),
          )
        }

        return Promise.resolve(Response.json({ entries: [], nextCursor: null }))
      }),
    )
    const { user } = renderApp(fakeSessionSource({ session: { ...session, workspaces: [], platformAdmin: true } }), '/audit')

    const filter = await screen.findByRole('combobox', { name: 'Workspace' })
    expect(within(filter).getAllByRole('option').map((option) => option.textContent)).toEqual(['All entries you can see', 'Gamma'])
    await user.selectOptions(filter, 'gamma')

    expect(await screen.findByText('No entries yet.')).toBeInTheDocument()
    expect(urls).toContain(`${AUDIT_API_URL}?workspace=gamma`)
  })

  it('drops an older page that arrives after the filter changed', async () => {
    let answerOlder: (response: Response) => void = () => undefined
    const older = new Promise<Response>((resolve) => {
      answerOlder = resolve
    })
    stubAuditApi((url) => {
      if (url.includes('cursor=')) {
        return older
      }

      return url.includes('workspace=alpha')
        ? Response.json({ entries: [entry('e-9', 'workspace.member_removed')], nextCursor: null })
        : Response.json({ entries: [entry('e-2', 'workspace.member_role_changed')], nextCursor: 'next-page' })
    })
    const { user } = renderApp(fakeSessionSource({ session }), '/audit')

    await user.click(await screen.findByRole('button', { name: 'Load older entries' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace' }), 'alpha')
    expect(await screen.findByText('workspace.member_removed')).toBeInTheDocument()

    // Let the late answer, and anything React would do with it, run to the end.
    await act(async () => {
      answerOlder(Response.json({ entries: [entry('e-1', 'workspace.member_added')], nextCursor: null }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(screen.queryByText('workspace.member_added')).not.toBeInTheDocument()
    expect(screen.getAllByRole('row')).toHaveLength(2)
  })

  it('shows "Page not found" when the server refuses the log', async () => {
    stubAuditApi(() => Response.json({ error: 'not_found' }, { status: 404 }))
    renderApp(fakeSessionSource({ session: { ...session, canViewAuditLog: false } }), '/audit')

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  })

  it('says so when the log cannot be loaded', async () => {
    stubAuditApi(() => new Response('down', { status: 503 }))
    renderApp(fakeSessionSource({ session }), '/audit')

    expect(await screen.findByText(/Could not load the audit log/u)).toBeInTheDocument()
  })
})
