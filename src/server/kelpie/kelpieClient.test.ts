import { describe, expect, it } from 'vitest'

import { FAKE_KELPIE_WORKSPACE, FAKE_WEBHOOK_SECRET, fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { ANSWER_MAX_BYTES, createKelpieClient, KELPIE_CONTACTS_PAGE_SIZE, KELPIE_WEBHOOK_EVENTS } from './kelpieClient.ts'
import type { KelpieContactsRead, KelpieFailure, KelpieMembersRead } from './kelpieClient.ts'

function foundOf(result: KelpieContactsRead): Extract<KelpieContactsRead, { kind: 'found' }> {
  expect(result.kind).toBe('found')

  if (result.kind !== 'found') {
    throw new Error(`The contacts read did not find the list: ${result.kind}`)
  }

  return result
}

const ORIGIN = 'https://au.kelpiecrm.com'
const KEY = 'kp_live_example_key_1234'

describe('checking a Kelpie workspace key', () => {
  it('reports the workspace the key reaches when all four checks answer 2xx', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })

    expect(await client.check(ORIGIN, KEY)).toEqual({ kind: 'working', workspace: FAKE_KELPIE_WORKSPACE })
  })

  it('makes the four reads in order, sending the key as a bearer token to the origin only', async () => {
    const fake = fakeKelpie()

    await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).check(ORIGIN, KEY)

    expect(fake.calls.map((call) => call.url)).toEqual([
      `${ORIGIN}/mcp`,
      `${ORIGIN}/v1/workspaces/${FAKE_KELPIE_WORKSPACE.id}/members`,
      `${ORIGIN}/v1/companies?limit=1`,
      `${ORIGIN}/v1/pipeline_stages?limit=1`,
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
    // Kelpie's read:objects does not include pipeline_stages:read, so a key can pass the companies list and fail here (VEL-560).
    [{ stagesStatus: 403 }, 'missing_scope'],
    [{ stagesStatus: 503 }, 'kelpie_error'],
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

  it('reads the record from its collection with the key as a bearer token, keeping only the id, name, summary and stage', async () => {
    const fake = fakeKelpie({ records: found })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({
      kind: 'found',
      record: { id: ID, name: 'Acme Hosting', summary: 'Our hosting provider', stageId: null },
    })
    expect(fake.calls).toEqual([{ method: 'GET', url: `${ORIGIN}/v1/companies/${ID}`, authorization: `Bearer ${KEY}` }])
  })

  it.each([[undefined], [null], [''], ['   ']])('treats a summary of %j as none', async (summary) => {
    const body = summary === undefined ? { id: ID, name: 'Acme' } : { id: ID, name: 'Acme', summary }
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${ID}`]: body } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'companies', ID)).toEqual({ kind: 'found', record: { id: ID, name: 'Acme', summary: null, stageId: null } })
  })

  it('keeps the stage id a deal names (VEL-560)', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { 'deals/del_1': { id: 'del_1', name: 'Renewal', stage_id: 'stg_won' } } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'deals', 'del_1')).toEqual({ kind: 'found', record: { id: 'del_1', name: 'Renewal', summary: null, stageId: 'stg_won' } })
  })

  it.each([[null], ['']])('reads a stage id of %j as none', async (stageId) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { 'deals/del_1': { id: 'del_1', name: 'Renewal', stage_id: stageId } } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'deals', 'del_1')).toEqual({ kind: 'found', record: { id: 'del_1', name: 'Renewal', summary: null, stageId: null } })
  })

  it('refuses a stage id that is not a string', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { 'deals/del_1': { id: 'del_1', name: 'Renewal', stage_id: 7 } } }).fetch, timeoutMs: 1_000 })

    expect(await client.getRecord(ORIGIN, KEY, 'deals', 'del_1')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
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

describe('reading one Kelpie pipeline stage (VEL-560)', () => {
  const STAGE = 'stg_01J8ZQ3R9V6X'
  const stages = { [STAGE]: { id: STAGE, kind: 'deal', slug: 'won', label: 'Won', open: false, sort_order: 4 } }

  it('reads the stage with the key as a bearer token, keeping only the id and label', async () => {
    const fake = fakeKelpie({ stages })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'found', stage: { id: STAGE, label: 'Won' } })
    expect(fake.calls).toEqual([{ method: 'GET', url: `${ORIGIN}/v1/pipeline_stages/${STAGE}`, authorization: `Bearer ${KEY}` }])
  })

  it.each<[number, KelpieFailure]>([
    [401, 'key_refused'],
    [403, 'missing_scope'],
    [404, 'unexpected_answer'],
    [429, 'rate_limited'],
    [500, 'kelpie_error'],
    [418, 'unexpected_answer'],
  ])('maps a %i answer to %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ stageStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure })
  })

  it('treats a stage Kelpie does not hold as an unexpected answer, not a missing workspace', async () => {
    expect(await createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, 'stg_missing')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it.each([[{ id: STAGE }], [{ id: STAGE, label: 3 }], [{ id: 'stg_OTHER', label: 'Won' }], ['not an object']])('refuses a body of %j', async (body) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ stages: { [STAGE]: body } }).fetch, timeoutMs: 1_000 })

    expect(await client.getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('never sends a stage id that is not safe in a path', async () => {
    const fake = fakeKelpie({ stages })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, '../members')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(fake.calls).toHaveLength(0)
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a request that does not answer in time as timed out, and a network fault as unreachable', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure: 'timed_out' })
    expect(await createKelpieClient({ fetch: unreachable, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure: 'unreachable' })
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

    expect(await createKelpieClient({ fetch: endless, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(pulled).toBeLessThan(ANSWER_MAX_BYTES + 4 * chunk.byteLength)
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie({ stages }).fetch, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE),
      createKelpieClient({ fetch: fakeKelpie({ stageStatus: 401 }).fetch, timeoutMs: 1_000 }).getStage(ORIGIN, KEY, STAGE),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})

describe('searching one Kelpie collection (VEL-558)', () => {
  const ACME = { id: 'com_1', title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider', target_type: null, target_id: null }

  it('sends the query, the type and the limit in the query string, with the key as a bearer token', async () => {
    const fake = fakeKelpie({ searchItems: { company: [ACME] } })

    const result = await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme & co?', 10)

    expect(result).toEqual({ kind: 'found', items: [{ id: 'com_1', title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' }] })
    expect(fake.calls).toHaveLength(1)
    const url = new URL(fake.calls[0]?.url ?? '')
    expect(`${url.origin}${url.pathname}`).toBe(`${ORIGIN}/v1/search`)
    expect([...url.searchParams]).toEqual([
      ['q', 'acme & co?'],
      ['type', 'company'],
      ['limit', '10'],
    ])
    expect(fake.calls[0]?.authorization).toBe(`Bearer ${KEY}`)
  })

  it.each([
    ['deals', 'deal'],
    ['opportunities', 'opportunity'],
    ['partnerships', 'partnership'],
  ] as const)('asks for %s by the type %s, and reads only that group', async (collection, type) => {
    const fake = fakeKelpie({ searchBody: { groups: [{ type: 'company', items: [ACME] }, { type, items: [{ ...ACME, id: 'x_1' }] }] } })

    const result = await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).search(ORIGIN, KEY, collection, 'acme', 5)

    expect(new URL(fake.calls[0]?.url ?? '').searchParams.get('type')).toBe(type)
    expect(result).toEqual({ kind: 'found', items: [{ id: 'x_1', title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' }] })
  })

  it('reads a missing subtitle or snippet as null, and a missing group as no items', async () => {
    const bare = { id: 'com_2', title: 'Bare' }
    const client = createKelpieClient({ fetch: fakeKelpie({ searchItems: { company: [bare, { ...bare, id: 'com_3', subtitle: null, snippet: null }] } }).fetch, timeoutMs: 1_000 })

    expect(await client.search(ORIGIN, KEY, 'companies', 'bare', 10)).toEqual({
      kind: 'found',
      items: [
        { id: 'com_2', title: 'Bare', subtitle: null, snippet: null },
        { id: 'com_3', title: 'Bare', subtitle: null, snippet: null },
      ],
    })

    const empty = createKelpieClient({ fetch: fakeKelpie({ searchBody: { groups: [] } }).fetch, timeoutMs: 1_000 })
    expect(await empty.search(ORIGIN, KEY, 'companies', 'x', 10)).toEqual({ kind: 'found', items: [] })
  })

  it('keeps at most the limit, whatever Kelpie sends', async () => {
    const many = Array.from({ length: 5 }, (_unused, index) => ({ ...ACME, id: `com_${index}` }))
    const client = createKelpieClient({ fetch: fakeKelpie({ searchBody: { groups: [{ type: 'company', items: many }] } }).fetch, timeoutMs: 1_000 })

    const result = await client.search(ORIGIN, KEY, 'companies', 'acme', 2)

    expect(result.kind === 'found' ? result.items.map((item) => item.id) : result).toEqual(['com_0', 'com_1'])
  })

  it.each<[number, KelpieFailure]>([
    [401, 'key_refused'],
    [403, 'missing_scope'],
    [404, 'workspace_not_found'],
    [429, 'rate_limited'],
    [503, 'kelpie_error'],
    [422, 'unexpected_answer'],
  ])('maps a %i to %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ searchStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure })
  })

  it('keeps an item with an empty id or no title beside good ones, for the provider to drop', async () => {
    const items = [{ id: 'com_1' }, { id: '', title: 'x' }, { id: 'com_3', title: null }, ACME]
    const client = createKelpieClient({ fetch: fakeKelpie({ searchBody: { groups: [{ type: 'company', items }] } }).fetch, timeoutMs: 1_000 })

    expect(await client.search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({
      kind: 'found',
      items: [
        { id: 'com_1', title: '', subtitle: null, snippet: null },
        { id: '', title: 'x', subtitle: null, snippet: null },
        { id: 'com_3', title: '', subtitle: null, snippet: null },
        { id: 'com_1', title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' },
      ],
    })
  })

  it.each([
    [{ groups: [{ type: 'company', items: [{ title: 'No id' }] }] }],
    [{ groups: [{ type: 'company', items: [{ id: 42, title: 'x' }] }] }],
    [{ items: [] }],
    ['not an object'],
  ])('refuses a body of %j', async (body) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ searchBody: body }).fetch, timeoutMs: 1_000 })

    expect(await client.search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a request that does not answer in time as timed out, and a network fault as unreachable', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure: 'timed_out' })
    expect(await createKelpieClient({ fetch: unreachable, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure: 'unreachable' })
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

    expect(await createKelpieClient({ fetch: endless, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', 10)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(pulled).toBeLessThan(ANSWER_MAX_BYTES + 4 * chunk.byteLength)
  })

  it.each([0, 201, 1.5])('throws for a limit of %d, which only a bug could send', async (limit) => {
    const fake = fakeKelpie()

    await expect(createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', limit)).rejects.toThrow(/limit/u)
    expect(fake.calls).toHaveLength(0)
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie({ searchItems: { company: [ACME] } }).fetch, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', 10),
      createKelpieClient({ fetch: fakeKelpie({ searchStatus: 401 }).fetch, timeoutMs: 1_000 }).search(ORIGIN, KEY, 'companies', 'acme', 10),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})

describe('reading the contacts at a Kelpie company (VEL-559)', () => {
  const COMPANY = 'com_1'
  const DANA = { id: 'per_1', name: 'Dana Smith', email: 'dana@acme.example' }
  const SAM = { id: 'per_2', name: 'Sam Lee', email: null }

  it('joins each person with the titles of their positions, sending the company and page size with the key as a bearer token', async () => {
    const fake = fakeKelpie({
      people: [DANA, SAM],
      positions: [
        { person_id: 'per_1', title: 'CTO' },
        { person_id: 'per_1', title: 'Board observer' },
        { person_id: 'per_9', title: 'Not in the people list' },
      ],
    })

    const result = await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)

    expect(result).toEqual({
      kind: 'found',
      contacts: [
        { personId: 'per_1', name: 'Dana Smith', email: 'dana@acme.example', titles: ['CTO', 'Board observer'] },
        { personId: 'per_2', name: 'Sam Lee', email: null, titles: [] },
      ],
      truncated: false,
    })
    expect(fake.calls.map((call) => call.url)).toEqual([
      `${ORIGIN}/v1/people?company_id=${COMPANY}&limit=${KELPIE_CONTACTS_PAGE_SIZE}`,
      `${ORIGIN}/v1/positions?company_id=${COMPANY}&limit=${KELPIE_CONTACTS_PAGE_SIZE}`,
    ])
    for (const call of fake.calls) {
      expect(call.authorization).toBe(`Bearer ${KEY}`)
    }
  })

  it('reads a missing name, email or title as empty, null or no title', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ people: [{ id: 'per_3' }], positions: [{ person_id: 'per_3', title: null }] }).fetch, timeoutMs: 1_000 })

    expect(foundOf(await client.contacts(ORIGIN, KEY, COMPANY)).contacts).toEqual([{ personId: 'per_3', name: '', email: null, titles: [] }])
  })

  it('drops an item that does not read, and keeps a person listed twice once', async () => {
    const client = createKelpieClient({
      fetch: fakeKelpie({
        people: [{ name: 'No id' }, 'not a person', DANA, { ...DANA, name: 'Dana again' }],
        positions: ['not a position', { person_id: '', title: 'Blank id' }],
      }).fetch,
      timeoutMs: 1_000,
    })

    expect(foundOf(await client.contacts(ORIGIN, KEY, COMPANY)).contacts).toEqual([{ personId: 'per_1', name: 'Dana Smith', email: 'dana@acme.example', titles: [] }])
  })

  it('keeps one page of people and reports truncated when Kelpie holds more', async () => {
    const people = Array.from({ length: KELPIE_CONTACTS_PAGE_SIZE + 1 }, (_, index) => ({ id: `per_${index}`, name: `Person ${index}` }))

    const found = foundOf(await createKelpieClient({ fetch: fakeKelpie({ people }).fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY))

    expect(found.truncated).toBe(true)
    expect(found.contacts).toHaveLength(KELPIE_CONTACTS_PAGE_SIZE)
  })

  it('reports truncated when Kelpie holds more positions than one page', async () => {
    const positions = Array.from({ length: KELPIE_CONTACTS_PAGE_SIZE + 1 }, (_, index) => ({ person_id: 'per_1', title: `Title ${index}` }))

    const found = foundOf(await createKelpieClient({ fetch: fakeKelpie({ people: [DANA], positions }).fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY))

    expect(found.truncated).toBe(true)
    expect(found.contacts).toHaveLength(1)
  })

  it.each<[FakeKelpieOptions, KelpieFailure]>([
    [{ contactsStatus: 401 }, 'key_refused'],
    [{ contactsStatus: 403 }, 'missing_scope'],
    [{ contactsStatus: 404 }, 'unexpected_answer'],
    [{ contactsStatus: 429 }, 'rate_limited'],
    [{ contactsStatus: 503 }, 'kelpie_error'],
  ])('maps the answers %j to %s', async (options, failure) => {
    expect(await createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure })
  })

  it('stops at the people list when it fails, so positions are never asked for', async () => {
    const fake = fakeKelpie({ contactsStatus: 401 })

    await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)

    expect(fake.calls).toHaveLength(1)
  })

  it('fails the whole read when the positions list fails after the people list answered', async () => {
    const people = fakeKelpie({ people: [DANA] })
    const positionsDown = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new URL(input instanceof Request ? input.url : input.toString()).pathname === '/v1/positions'
        ? Promise.resolve(Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status: 503 }))
        : people.fetch(input, init)

    expect(await createKelpieClient({ fetch: positionsDown, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'kelpie_error' })
  })

  it('refuses a list that is not a list of items, and a body that is not JSON', async () => {
    const notAList = (): Promise<Response> => Promise.resolve(Response.json({ items: [] }))
    const notJson = (): Promise<Response> => Promise.resolve(new Response('<html>', { status: 200, headers: { 'content-type': 'application/json' } }))

    expect(await createKelpieClient({ fetch: notAList, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(await createKelpieClient({ fetch: notJson, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a request that does not answer in time as timed out, and a network fault as unreachable', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'timed_out' })
    expect(await createKelpieClient({ fetch: unreachable, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY)).toEqual({ kind: 'failing', failure: 'unreachable' })
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie({ people: [DANA], positions: [{ person_id: 'per_1', title: 'CTO' }] }).fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY),
      createKelpieClient({ fetch: fakeKelpie({ contactsStatus: 401 }).fetch, timeoutMs: 1_000 }).contacts(ORIGIN, KEY, COMPANY),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})

describe('listing the members of a Kelpie workspace (VEL-561)', () => {
  const WORKSPACE = 'ws_01EXAMPLE'
  const ALEX = { id: 'mem_1', user_id: 'usr_1', name: 'Alex Doe', email: 'alex@example.com', role: 'admin', joined_at: '2026-11-01T00:00:00.000Z' }

  function membersOf(result: KelpieMembersRead) {
    expect(result.kind).toBe('found')

    if (result.kind !== 'found') {
      throw new Error(`The members read did not find the list: ${result.kind}`)
    }

    return result.members
  }

  it('reads the workspace members with the key as a bearer token, keeping only the id, name, email and role', async () => {
    const fake = fakeKelpie({ members: [ALEX] })

    const result = await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE)

    expect(result).toEqual({ kind: 'found', members: [{ id: 'mem_1', name: 'Alex Doe', email: 'alex@example.com', role: 'admin' }] })
    expect(fake.calls.map((call) => call.url)).toEqual([`${ORIGIN}/v1/workspaces/${WORKSPACE}/members`])
    expect(fake.calls[0]?.authorization).toBe(`Bearer ${KEY}`)
  })

  it('reads a missing name, email or role as empty or null, and drops items that do not read or repeat', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ members: [{ id: 'mem_2' }, 'not a member', { name: 'No id' }, ALEX, { ...ALEX, name: 'Alex again' }] }).fetch, timeoutMs: 1_000 })

    expect(membersOf(await client.members(ORIGIN, KEY, WORKSPACE))).toEqual([
      { id: 'mem_2', name: '', email: null, role: null },
      { id: 'mem_1', name: 'Alex Doe', email: 'alex@example.com', role: 'admin' },
    ])
  })

  it('fails with too_many_members when Kelpie names a next page, rather than drop members', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ members: [ALEX], membersNextCursor: 'cursor-2' }).fetch, timeoutMs: 1_000 })

    expect(await client.members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure: 'too_many_members' })
  })

  it('never sends a workspace id that is not safe in a path', async () => {
    const fake = fakeKelpie()

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, '../companies')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(fake.calls).toHaveLength(0)
  })

  it.each<[FakeKelpieOptions, KelpieFailure]>([
    [{ membersStatus: 401 }, 'key_refused'],
    [{ membersStatus: 403 }, 'missing_scope'],
    [{ membersStatus: 404 }, 'workspace_not_found'],
    [{ membersStatus: 429 }, 'rate_limited'],
    [{ membersStatus: 503 }, 'kelpie_error'],
  ])('maps the answers %j to %s', async (options, failure) => {
    expect(await createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure })
  })

  it('refuses a list that is not a list of items, a body that is not JSON, and a body longer than the cap', async () => {
    const notAList = (): Promise<Response> => Promise.resolve(Response.json({ members: [] }))
    const notJson = (): Promise<Response> => Promise.resolve(new Response('<html>', { status: 200, headers: { 'content-type': 'application/json' } }))
    const tooLong = (): Promise<Response> => Promise.resolve(new Response(`{"data":[],"pad":"${'x'.repeat(ANSWER_MAX_BYTES)}"}`, { status: 200 }))

    for (const fetch of [notAList, notJson, tooLong]) {
      expect(await createKelpieClient({ fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    }
  })

  it('treats a redirect as a failure, and asks fetch not to follow it', async () => {
    const seen: (RequestInit | undefined)[] = []
    const redirecting = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(init)
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    }

    expect(await createKelpieClient({ fetch: redirecting, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure: 'redirected' })
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('reports a request that does not answer in time as timed out, and a network fault as unreachable', async () => {
    const hanging = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal

        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))

    expect(await createKelpieClient({ fetch: hanging, timeoutMs: 20 }).members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure: 'timed_out' })
    expect(await createKelpieClient({ fetch: unreachable, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE)).toEqual({ kind: 'failing', failure: 'unreachable' })
  })

  it('never returns the key in any result', async () => {
    const results = await Promise.all([
      createKelpieClient({ fetch: fakeKelpie({ members: [ALEX] }).fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE),
      createKelpieClient({ fetch: fakeKelpie({ membersStatus: 401 }).fetch, timeoutMs: 1_000 }).members(ORIGIN, KEY, WORKSPACE),
    ])

    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})

describe('listing, registering and deleting Kelpie webhooks (VEL-562)', () => {
  const HOOK_URL = 'https://lumen.example/v1/kelpie/webhooks/ws_1'

  it('lists the webhooks with the key as a bearer token, keeping only the id and address', async () => {
    const fake = fakeKelpie({ webhooks: [{ id: 'whk_1', url: HOOK_URL }] })

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).listWebhooks(ORIGIN, KEY)).toEqual({ kind: 'found', webhooks: [{ id: 'whk_1', url: HOOK_URL }] })
    expect(fake.calls).toEqual([{ method: 'GET', url: `${ORIGIN}/v1/webhooks?limit=200`, authorization: `Bearer ${KEY}` }])
  })

  it('follows the cursor to the next page', async () => {
    const urls: string[] = []
    const pages = [
      { data: [{ id: 'whk_1', url: HOOK_URL }], next_cursor: 'c2' },
      { data: [{ id: 'whk_2', url: 'https://example.com/hook' }], next_cursor: null },
    ]
    const fetch = (input: string | URL | Request): Promise<Response> => {
      urls.push(String(input))
      return Promise.resolve(Response.json(pages[urls.length - 1]))
    }

    const read = await createKelpieClient({ fetch, timeoutMs: 1_000 }).listWebhooks(ORIGIN, KEY)

    expect(read).toEqual({ kind: 'found', webhooks: [{ id: 'whk_1', url: HOOK_URL }, { id: 'whk_2', url: 'https://example.com/hook' }] })
    expect(urls[1]).toBe(`${ORIGIN}/v1/webhooks?limit=200&cursor=c2`)
  })

  it.each<[number, KelpieFailure]>([
    [401, 'key_refused'],
    [403, 'missing_scope'],
    [404, 'unexpected_answer'],
    [429, 'rate_limited'],
    [503, 'kelpie_error'],
  ])('reports a list answered %i as %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ webhooksStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.listWebhooks(ORIGIN, KEY)).toEqual({ kind: 'failing', failure })
  })

  it('registers a webhook with only the address and events, and returns the secret Kelpie gives once', async () => {
    const fake = fakeKelpie()
    const created = await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).createWebhook(ORIGIN, KEY, { url: HOOK_URL, events: KELPIE_WEBHOOK_EVENTS })

    expect(created).toEqual({ kind: 'created', webhook: { id: 'whk_fake_1', secret: FAKE_WEBHOOK_SECRET } })
    expect(fake.webhooks).toEqual([{ id: 'whk_fake_1', url: HOOK_URL, events: [...KELPIE_WEBHOOK_EVENTS] }])
    expect(fake.calls[0]).toEqual({ method: 'POST', url: `${ORIGIN}/v1/webhooks`, authorization: `Bearer ${KEY}` })
  })

  it.each<[number, KelpieFailure]>([
    [403, 'missing_scope'],
    [409, 'webhook_refused'],
    [422, 'webhook_refused'],
    [503, 'kelpie_error'],
  ])('reports a registration answered %i as %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ createWebhookStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.createWebhook(ORIGIN, KEY, { url: HOOK_URL, events: KELPIE_WEBHOOK_EVENTS })).toEqual({ kind: 'failing', failure })
  })

  it('refuses a registration answer with no secret', async () => {
    const fetch = (): Promise<Response> => Promise.resolve(Response.json({ id: 'whk_1', url: HOOK_URL }, { status: 201 }))

    expect(await createKelpieClient({ fetch, timeoutMs: 1_000 }).createWebhook(ORIGIN, KEY, { url: HOOK_URL, events: KELPIE_WEBHOOK_EVENTS })).toEqual({
      kind: 'failing',
      failure: 'unexpected_answer',
    })
  })

  it('deletes a webhook, and reports one Kelpie does not have as not found', async () => {
    const fake = fakeKelpie({ webhooks: [{ id: 'whk_1', url: HOOK_URL }] })
    const client = createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 })

    expect(await client.deleteWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'deleted' })
    expect(await client.deleteWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'not_found' })
    expect(fake.calls[0]).toEqual({ method: 'DELETE', url: `${ORIGIN}/v1/webhooks/whk_1`, authorization: `Bearer ${KEY}` })
  })

  it('reads one webhook by id, and reports one Kelpie does not have as not found', async () => {
    const fake = fakeKelpie({ webhooks: [{ id: 'whk_1', url: HOOK_URL }] })
    const client = createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 })

    expect(await client.getWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'found', webhook: { id: 'whk_1', url: HOOK_URL } })
    expect(await client.getWebhook(ORIGIN, KEY, 'whk_2')).toEqual({ kind: 'not_found' })
    expect(fake.calls[0]).toEqual({ method: 'GET', url: `${ORIGIN}/v1/webhooks/whk_1`, authorization: `Bearer ${KEY}` })
  })

  it.each<[number, KelpieFailure]>([
    [401, 'key_refused'],
    [403, 'missing_scope'],
    [429, 'rate_limited'],
    [503, 'kelpie_error'],
  ])('reports a webhook read answered %i as %s', async (status, failure) => {
    const client = createKelpieClient({ fetch: fakeKelpie({ getWebhookStatus: status }).fetch, timeoutMs: 1_000 })

    expect(await client.getWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'failing', failure })
  })

  it('refuses a webhook read that answers about another webhook, and never sends an unsafe id', async () => {
    const fetch = (): Promise<Response> => Promise.resolve(Response.json({ id: 'whk_other', url: HOOK_URL }))
    const fake = fakeKelpie()

    expect(await createKelpieClient({ fetch, timeoutMs: 1_000 }).getWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).getWebhook(ORIGIN, KEY, '../companies')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(fake.calls).toEqual([])
  })

  it('never sends a webhook id that is not safe in a path', async () => {
    const fake = fakeKelpie()

    expect(await createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }).deleteWebhook(ORIGIN, KEY, '../companies')).toEqual({ kind: 'failing', failure: 'unexpected_answer' })
    expect(fake.calls).toEqual([])
  })

  it('reports a delete Kelpie refuses', async () => {
    const client = createKelpieClient({ fetch: fakeKelpie({ deleteWebhookStatus: 403 }).fetch, timeoutMs: 1_000 })

    expect(await client.deleteWebhook(ORIGIN, KEY, 'whk_1')).toEqual({ kind: 'failing', failure: 'missing_scope' })
  })
})
