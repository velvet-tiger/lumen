import { describe, expect, it } from 'vitest'

import { FAKE_KELPIE_WORKSPACE, fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { ANSWER_MAX_BYTES, createKelpieClient } from './kelpieClient.ts'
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

describe('reading one Kelpie record', () => {
  const ID = 'com_01J8ZQ3R9V6X'
  const found = { [`companies/${ID}`]: { id: ID, name: 'Acme Hosting', summary: 'Our hosting provider', website: 'https://acme.example' } }

  it('reads the record from its collection with the key as a bearer token, keeping only the id, name and summary', async () => {
    const fake = fakeKelpie({ records: found })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({
      kind: 'found',
      record: { id: ID, name: 'Acme Hosting', summary: 'Our hosting provider' },
    })
    expect(fake.calls).toEqual([{ method: 'GET', url: `${ORIGIN}/v1/companies/${ID}`, authorization: `Bearer ${KEY}` }])
  })

  it.each([[undefined], [null], [''], ['   ']])('treats a summary of %j as none', async (summary) => {
    const body = summary === undefined ? { id: ID, name: 'Acme' } : { id: ID, name: 'Acme', summary }
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${ID}`]: body } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'found', record: { id: ID, name: 'Acme', summary: null } })
  })

  it('answers not_found on a 404', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'deals', 'del_missing')).toEqual({ kind: 'not_found' })
  })

  it.each<[number, KelpieFailure]>([
    [401, 'key_refused'],
    [403, 'missing_scope'],
    [429, 'rate_limited'],
    [500, 'kelpie_error'],
    [503, 'kelpie_error'],
    [418, 'unexpected_answer'],
  ])('maps a %i answer to %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ recordStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure })
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 301, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a read that does not answer in time as timed out', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'timed_out' })
  })

  it('refuses an answer about another record', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${ID}`]: { id: 'com_OTHER', name: 'Someone else' } } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it.each([[{ id: ID }], [{ id: ID, name: '' }], [{ id: ID, name: 42 }], ['not an object'], [[]]])('refuses a body of %j', async (body) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${ID}`]: body } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('refuses a body that is not JSON', async () => {
    const text = (): Promise<Response> => Promise.resolve(new Response('<html>hello</html>', { status: 200, headers: { 'content-type': 'text/html' } }))

    expect(await createKelpieClient({ fetch: text, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('refuses a body longer than the cap, without reading the rest', async () => {
    let pulled = 0
    const chunk = new Uint8Array(64 * 1024).fill(0x20)
    const endless = (): Promise<Response> =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += chunk.byteLength
              controller.enqueue(chunk)
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )

    expect(await createKelpieClient({ fetch: endless, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(pulled).toBeLessThan(ANSWER_MAX_BYTES + 4 * chunk.byteLength)
  })

  it('reports a body that stops arriving before the timeout as timed out', async () => {
    const stalling = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const signal = init?.signal
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'))
          signal?.addEventListener('abort', () => controller.error(signal.reason))
        },
      })

      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
    }

    expect(await createKelpieClient({ fetch: stalling, timeoutMs: 20 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'timed_out' })
  })

  it('reports a connection that breaks mid-body as unreachable', async () => {
    const breaking = (): Promise<Response> => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'))
          controller.error(new TypeError('terminated'))
        },
      })

      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
    }

    expect(await createKelpieClient({ fetch: breaking, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'failing', failure: 'unreachable' })
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie({ records: found }).fetch, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID),
      createKelpieClient({ fetch: fakeKelpie({ recordStatus: 401 }).fetch, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID),
      createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})
