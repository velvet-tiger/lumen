import { describe, expect, it } from 'vitest'

import { FAKE_KELPIE_WORKSPACE, fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { createKelpieClient } from './kelpieClient.ts'
import type { KelpieFailure } from './kelpieClient.ts'

const ORIGIN = 'https://au.kelpiecrm.com'
const KEY = 'kp_live_example_key_1234'

describe('checking a Kelpie workspace key', () => {
  it('reports the workspace the key reaches when all three checks answer 2xx', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })

    expect(await client.check(ORIGIN, KEY)).toEqual({ kind: 'working', workspace: FAKE_KELPIE_WORKSPACE })
  })

  it('makes the three reads in order, sending the key as a bearer token to the origin only', async () => {
    const fake = fakeKelpie()

    await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY)

    expect(fake.calls.map((call) => call.url)).toEqual([
      `${ORIGIN}/mcp`,
      `${ORIGIN}/v1/workspaces/${FAKE_KELPIE_WORKSPACE.id}/members`,
      `${ORIGIN}/v1/companies?limit=1`,
    ])
    for (const call of fake.calls) {
      expect(call.authorization).toBe(`Bearer ${KEY}`)
    }
  })

  it('stops at the first check that fails, so later endpoints are never called', async () => {
    const fake = fakeKelpie({ mcpStatus: 401 })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure: 'key_refused' })
    expect(fake.calls).toHaveLength(1)
  })

  it.each<[FakeKelpieOptions, KelpieFailure]>([
    [{ mcpStatus: 401 }, 'key_refused'],
    [{ mcpStatus: 404 }, 'workspace_not_found'],
    [{ membersStatus: 401 }, 'key_refused'],
    [{ membersStatus: 403 }, 'missing_scope'],
    [{ membersStatus: 404 }, 'workspace_not_found'],
    [{ membersStatus: 429 }, 'rate_limited'],
    [{ companiesStatus: 403 }, 'missing_scope'],
    [{ companiesStatus: 503 }, 'kelpie_error'],
    [{ companiesStatus: 418 }, 'unexpected_answer'],
  ])('maps the answers %j to %s', async (options, failure) => {
    expect(await createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure })
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a request that does not answer in time as timed out', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure: 'timed_out' })
  })

  it('reports a network fault as unreachable', async () => {
    const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))

    expect(await createKelpieClient({ fetch: unreachable, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure: 'unreachable' })
  })

  it.each<[string, FakeKelpieOptions]>([
    ['a workspace text that is not JSON', { workspaceText: 'not json' }],
    ['a workspace with no name', { workspaceText: JSON.stringify({ id: 'kelpie-ws-1' }) }],
    ['a workspace with an empty id', { workspaceText: JSON.stringify({ id: '', name: 'Named' }) }],
  ])('reports %s as an unexpected answer', async (_description, options) => {
    expect(await createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({
      kind: 'failing',
      failure: 'unexpected_answer',
    })
  })

  it('reports an MCP answer that flags an error as an unexpected answer', async () => {
    const flagged = (): Promise<Response> =>
      Promise.resolve(
        Response.json({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: JSON.stringify(FAKE_KELPIE_WORKSPACE) }] } }),
      )

    expect(await createKelpieClient({ fetch: flagged, timeoutMs: 1_000 }).check(ORIGIN, KEY)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY),
      createKelpieClient({ fetch: fakeKelpie({ mcpStatus: 401 }).fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY),
      createKelpieClient({ fetch: fakeKelpie({ companiesStatus: 503 }).fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})
