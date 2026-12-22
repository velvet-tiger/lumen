import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useRouteError } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { messageOf } from '../api/request.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import { callLumen, extensionPath, useLumenRead } from './callLumen.ts'
import { Link } from './Link.tsx'
import { ReadStatus } from './ReadStatus.tsx'
import { refusalMessage } from './refusals.ts'
import { screenPath } from './screenPath.ts'
import { useNavigate } from './useNavigate.ts'
import type { Navigate } from './useNavigate.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const readTitle = z.object({ title: z.string() }).parse

describe('callLumen', () => {
  it('sends the request with the session and gives back what `read` makes of the answer', async () => {
    const api = stubApi({ 'POST /v1/ext/rota/workspaces/alpha/rotas': () => Response.json({ title: 'Front desk' }) })

    const result = await callLumen({ method: 'POST', path: '/v1/ext/rota/workspaces/alpha/rotas', body: { title: 'Front desk' } }, (answer) => readTitle(answer).title)

    expect(result).toEqual({ kind: 'ok', status: 200, value: 'Front desk' })
    expect(api.requests).toMatchObject([{ body: { title: 'Front desk' }, headers: { accept: 'application/json', 'content-type': 'application/json' } }])
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.credentials).toBe('same-origin')
  })

  it.each([
    'https://elsewhere.example/v1/things',
    '//elsewhere.example/v1/things',
    '/\\elsewhere.example/v1/things',
    'v1/things',
    '',
    '/healthz',
    '/v1',
    '/v1/../mcp',
    '/v1/%2e%2e/mcp',
    '/v1/x/..\\..\\mcp',
    '/v1/\t../../mcp',
    // These stay under /v1/, and name another route.
    '/v1/workspaces/hq/records/../archive',
    '/v1/workspaces/hq/records/%2E%2e/archive',
    '/v1/workspaces/hq/records/./archive',
    '/v1/workspaces/hq/records/..',
    '/v1/workspaces/hq/records\\archive',
    '/v1/workspaces/hq/records/a b',
  ])('refuses %j, and sends nothing', async (path) => {
    const api = stubApi({})

    await expect(callLumen({ method: 'GET', path }, () => null)).rejects.toThrow('callLumen calls paths that start with /v1/')
    expect(api.requests).toEqual([])
  })

  it('gives a refusal back with its code, and never reads it', async () => {
    stubApi({ 'GET /v1/things': () => refusal(401, 'unauthenticated') })
    const read = vi.fn()

    expect(await callLumen({ method: 'GET', path: '/v1/things' }, read)).toMatchObject({ kind: 'refused', status: 401, error: 'unauthenticated' })
    expect(read).not.toHaveBeenCalled()
  })

  it('rejects on a server error, and on an answer `read` throws on, with the cause', async () => {
    stubApi({ 'GET /v1/broken': () => new Response('no', { status: 500 }), 'GET /v1/odd': () => Response.json({ name: 1 }) })

    await expect(callLumen({ method: 'GET', path: '/v1/broken' }, readTitle)).rejects.toThrow('GET /v1/broken failed: the server answered 500.')
    await expect(callLumen({ method: 'GET', path: '/v1/odd' }, readTitle)).rejects.toMatchObject({
      message: 'GET /v1/odd returned an unexpected body.',
      cause: expect.any(z.ZodError),
    })
  })

  it('takes null as an answer, which an operation with no value gives', async () => {
    stubApi({ 'DELETE /v1/thing': () => Response.json(null), 'DELETE /v1/empty': () => new Response(null, { status: 204 }) })

    expect(await callLumen({ method: 'DELETE', path: '/v1/thing' }, (answer) => answer)).toEqual({ kind: 'ok', status: 200, value: null })
    expect(await callLumen({ method: 'DELETE', path: '/v1/empty' }, (answer) => answer)).toEqual({ kind: 'ok', status: 204, value: null })
  })
})

describe('extensionPath', () => {
  it('builds the path of an extension’s route in a workspace', () => {
    expect(extensionPath('rota', 'head-office', '/rotas?offset=1')).toBe('/v1/ext/rota/workspaces/head-office/rotas?offset=1')
    expect(extensionPath('rota', 'head-office', `/rotas/${encodeURIComponent('a/../b')}`)).toBe('/v1/ext/rota/workspaces/head-office/rotas/a%2F..%2Fb')
  })

  it.each(['rotas', '', '/../../../../workspaces', '/rotas/../../other/rotas', '/%2e%2e/other', '/rotas/../archive', '/rotas/.', '/rotas/a b'])('refuses %j, which is not one of the extension’s', (path) => {
    expect(() => extensionPath('rota', 'head-office', path)).toThrow('is not a path of the extension "rota"')
  })
})

describe('an id of `..` or `.`', () => {
  it.each(['..', '.'])('is refused in a path or as a workspace, because encoding leaves %j as it is', (id) => {
    expect(() => extensionPath('rota', 'head-office', `/rotas/${encodeURIComponent(id)}/archive`)).toThrow('is not a path of the extension "rota"')
    expect(() => extensionPath('rota', id, '/rotas')).toThrow('is not a path of the extension "rota"')
  })

  it('is fine in a query', () => {
    expect(extensionPath('rota', 'head-office', '/rotas?after=../x')).toBe('/v1/ext/rota/workspaces/head-office/rotas?after=../x')
  })
})

describe('Link and useNavigate', () => {
  const outside = ['new', './new', '../new', '', '?view=1', '#top', 'https://elsewhere.example/', '//elsewhere.example/', '/\\elsewhere.example/', '/\t/elsewhere.example/', 'javascript:alert(1)', '/w/alpha/../beta']

  /** Draws a link to `to`, and gives a function that goes there. */
  function open(to: string) {
    let go: Navigate = () => undefined

    function Page() {
      go = useNavigate()

      return <Link to={to}>Go</Link>
    }

    const router = createMemoryRouter([{ path: '*', element: <Page />, errorElement: <Failure /> }], { initialEntries: ['/w/alpha/rota'] })
    render(<RouterProvider router={router} />)

    return { router, go: () => go(to) }
  }

  function Failure() {
    return <p role="alert">{messageOf(useRouteError())}</p>
  }

  it('go to an address from the start of the app', async () => {
    const { router, go } = open('/w/alpha/rota/week%2012?view=1#top')

    expect(screen.getByRole('link', { name: 'Go' })).toHaveAttribute('href', '/w/alpha/rota/week%2012?view=1#top')
    await act(async () => go())
    expect(router.state.location).toMatchObject({ pathname: '/w/alpha/rota/week%2012', search: '?view=1', hash: '#top' })
  })

  it.each(outside)('both refuse %j, and name it', (to) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { router, go } = open(to)

    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('is not an address in this app')
    expect(go).toThrow(`"${to}" is not an address in this app`)
    expect(router.state.location.pathname).toBe('/w/alpha/rota')
  })
})

describe('useLumenRead', () => {
  it('goes back to loading at once when the path changes, and reads again on reload', async () => {
    const api = stubApi({ 'GET /v1/a': () => Response.json({ title: 'A' }), 'GET /v1/b': () => Response.json({ title: 'B' }) })
    const { result, rerender } = renderHook(({ path }) => useLumenRead(path, readTitle), { initialProps: { path: '/v1/a' } })
    await waitFor(() => expect(result.current.state).toEqual({ kind: 'loaded', value: { title: 'A' } }))

    rerender({ path: '/v1/b' })
    expect(result.current.state).toEqual({ kind: 'loading' })
    await waitFor(() => expect(result.current.state).toEqual({ kind: 'loaded', value: { title: 'B' } }))

    act(() => result.current.reload())
    await waitFor(() => expect(api.sent('GET', '/v1/b')).toHaveLength(2))
  })

  it('fails on a path outside the API', async () => {
    stubApi({})
    const { result } = renderHook(() => useLumenRead('/healthz', readTitle))

    await waitFor(() => expect(result.current.state).toMatchObject({ kind: 'failed', message: expect.stringContaining('/healthz') }))
  })
})

describe('ReadStatus', () => {
  it('shows an extension’s own message for its code, and Lumen’s without one', () => {
    const state = { kind: 'refused', status: 409, error: 'title_taken' } as const
    const { rerender } = render(<ReadStatus state={state} what="the rotas" messages={{ title_taken: 'Choose another title.' }} />)
    expect(screen.getByText('Could not load the rotas: Choose another title.')).toBeInTheDocument()

    rerender(<ReadStatus state={state} what="the rotas" />)
    expect(screen.getByText(/^Could not load the rotas: .*title_taken/u)).toBeInTheDocument()
  })

  it('shows why a read failed, and nothing once it has loaded', () => {
    const { container, rerender } = render(<ReadStatus state={{ kind: 'failed', message: 'No connection' }} what="the rotas" />)
    expect(screen.getByText('Could not load the rotas: No connection')).toBeInTheDocument()

    rerender(<ReadStatus state={{ kind: 'loaded', value: [] }} what="the rotas" />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('refusalMessage', () => {
  it('uses the extension’s own message first, then Lumen’s, and shows a code neither knows', () => {
    expect(refusalMessage('title_taken', { title_taken: 'Choose another title.' })).toBe('Choose another title.')
    expect(refusalMessage('forbidden', { forbidden: 'Ask an owner.' })).toBe('Ask an owner.')
    expect(refusalMessage('unauthenticated')).toContain('Your session has ended')
    expect(refusalMessage('title_taken')).toContain('title_taken')
    expect(refusalMessage('constructor', {})).toContain('constructor')
  })

  it('has general words for the codes any extension may answer', () => {
    expect(['forbidden', 'invalid_input', 'conflict'].map((code) => refusalMessage(code)).join(' ')).not.toMatch(/Kelpie|owner|Code:/u)
  })
})

describe('screenPath', () => {
  it.each([
    ['/w/alpha/rota', []],
    ['/w/alpha/rota/', []],
    ['/w/alpha/rota/2026/week%2012', ['2026', 'week 12']],
    ['/w/alpha/rota/a%2Fb', ['a/b']],
    ['/w/alpha/rota/100%/x', ['100%', 'x']],
  ])('reads %s', (pathname, expected) => {
    expect(screenPath(pathname)).toEqual(expected)
  })
})
