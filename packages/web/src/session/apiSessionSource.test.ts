import { describe, expect, it, vi } from 'vitest'

import { createApiSessionSource, SESSION_URL, SessionRequestError, SIGN_IN_URL, SIGN_OUT_URL } from './apiSessionSource.ts'
import { SessionParseError } from './session.ts'

const session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [],
  canViewAuditLog: false,
  platformAdmin: false,
}

/** A fetch that answers every call with `response`, and records the calls. */
function answering(response: () => Response) {
  return vi.fn<typeof fetch>(() => Promise.resolve(response()))
}

function source(fetch: typeof globalThis.fetch, redirectTo: (url: string) => void = vi.fn()) {
  return createApiSessionSource({ fetch, redirectTo })
}

const signal = new AbortController().signal

describe('getSession', () => {
  it('returns the parsed session on 200', async () => {
    const fetch = answering(() => Response.json(session))

    expect(await source(fetch).getSession(signal)).toEqual({ kind: 'signedIn', session })
    expect(fetch).toHaveBeenCalledWith(SESSION_URL, expect.objectContaining({ signal, credentials: 'same-origin' }))
  })

  it('says nobody is signed in on 401', async () => {
    const fetch = answering(() => Response.json({ error: 'unauthenticated' }, { status: 401 }))

    expect(await source(fetch).getSession(signal)).toEqual({ kind: 'signedOut' })
  })

  it('rejects on any other status', async () => {
    const fetch = answering(() => new Response('down', { status: 503, statusText: 'Service Unavailable' }))

    await expect(source(fetch).getSession(signal)).rejects.toThrow(SessionRequestError)
    await expect(source(fetch).getSession(signal)).rejects.toThrow(/503/u)
  })

  it('rejects a body that is not a session', async () => {
    const fetch = answering(() => Response.json({ account: { name: 'No Email' }, workspaces: [] }))

    await expect(source(fetch).getSession(signal)).rejects.toThrow(SessionParseError)
  })

  it('rejects when the request fails', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new TypeError('Failed to fetch')))

    await expect(source(fetch).getSession(signal)).rejects.toThrow('Failed to fetch')
  })
})

describe('signIn', () => {
  it('asks for Google sign-in back to this origin, then sends the browser to Google', async () => {
    const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=test'
    const fetch = answering(() => Response.json({ url: google, redirect: true }))
    const redirectTo = vi.fn<(url: string) => void>()

    await source(fetch, redirectTo).signIn()

    expect(redirectTo).toHaveBeenCalledWith(google)
    const [url, init] = fetch.mock.calls[0] ?? []
    expect(url).toBe(SIGN_IN_URL)
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' })
  })

  it('passes an MCP client’s signed request through, so the OAuth plugin brings the browser back to consent (VEL-550)', async () => {
    const fetch = answering(() => Response.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?state=test', redirect: true }))

    await source(fetch).signIn('client_id=abc&sig=signed')

    const [, init] = fetch.mock.calls[0] ?? []
    // A refused sign-in comes back to the consent page, with the signed query, not to '/'.
    expect(JSON.parse(String(init?.body))).toEqual({ provider: 'google', callbackURL: '/', errorCallbackURL: '/connect?client_id=abc&sig=signed', oauth_query: 'client_id=abc&sig=signed' })
  })

  it('rejects, and goes nowhere, when sign-in cannot start', async () => {
    const redirectTo = vi.fn<(url: string) => void>()
    const fetch = answering(() => Response.json({ message: 'Invalid origin' }, { status: 403 }))

    await expect(source(fetch, redirectTo).signIn()).rejects.toThrow(/403/u)
    expect(redirectTo).not.toHaveBeenCalled()
  })

  it.each([
    ['no URL', {}],
    ['a URL that is not https', { url: 'http://accounts.google.com/' }],
    ['a script URL', { url: 'javascript:alert(1)' }],
  ])('refuses to redirect to %s', async (_case, body) => {
    const redirectTo = vi.fn<(url: string) => void>()

    await expect(source(answering(() => Response.json(body)), redirectTo).signIn()).rejects.toThrow(SessionRequestError)
    expect(redirectTo).not.toHaveBeenCalled()
  })
})

describe('signOut', () => {
  it('posts to the sign-out endpoint', async () => {
    const fetch = answering(() => Response.json({ success: true }))

    await source(fetch).signOut()

    expect(fetch).toHaveBeenCalledWith(SIGN_OUT_URL, expect.objectContaining({ method: 'POST', credentials: 'same-origin' }))
  })

  it('rejects when the server refuses', async () => {
    const fetch = answering(() => new Response('', { status: 500, statusText: 'Internal Server Error' }))

    await expect(source(fetch).signOut()).rejects.toThrow(/Signing out failed/u)
  })
})
