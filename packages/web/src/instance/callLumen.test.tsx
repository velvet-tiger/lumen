import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { refusal, stubApi } from '../testing/fakeApi.ts'
import { callLumen, extensionPath, useLumenRead } from './callLumen.ts'
import { refusalMessage } from './refusals.ts'
import { screenPath } from './screenPath.ts'

afterEach(() => {
  vi.unstubAllGlobals()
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

  it.each(['rotas', '', '/../../../../workspaces', '/rotas/../../other/rotas', '/%2e%2e/other'])('refuses %j, which is not one of the extension’s', (path) => {
    expect(() => extensionPath('rota', 'head-office', path)).toThrow('is not a path of the extension "rota"')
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
