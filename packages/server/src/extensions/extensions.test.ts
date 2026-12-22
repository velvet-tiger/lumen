import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { workspaceMember } from '../db/schema/index.ts'
import { auditEntriesIn, failAuditEntries } from '../testing/audit.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { addBooking, bookingsIn } from '../testing/bookings.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import {
  bearer,
  BOOKINGS_PATH,
  bookingsPath,
  callerOf,
  clientFor,
  CREDENTIALS,
  EXTENSION_PROVENANCE,
  extensionWorld,
  keyOf,
  mcpClient,
  restAnswer,
  toolAnswer,
} from '../testing/extensions.ts'
import type { Answer, Args } from '../testing/extensions.ts'
import { fixtureBooking } from '../testing/fixtureInstance/schema.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { callTool, connectClient, mcpBearer } from '../testing/oauth.ts'
import { okValue } from '../testing/records.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { defineExtension, defineOperation } from './extension.ts'
import type { Extension } from './extension.ts'

/**
 * An instance's extension through the real app and `/mcp`, against real
 * Postgres (VEL-762): the fixture instance's bookings, called with a session
 * cookie, an API key and an OAuth connection. Each must meet the same
 * isolation, roles, provenance and audit as core's own routes and tools.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const listSchema = z.object({ bookings: z.array(z.object({ id: z.string(), label: z.string() })), total: z.number() })

describe.each(CREDENTIALS)('an extension called with %s (VEL-762)', (credential) => {
  it('reads and changes only the workspace it names, by list, count and id', async () => {
    const { app, person, home, other } = await extensionWorld(database.db, 'ext-iso')
    const mine = await addBooking(database.db, home.id, 'Mine')
    const theirs = await addBooking(database.db, other.id, 'Theirs')
    const client = await clientFor(database.db, app, credential, person, [home])

    expect(listSchema.parse((await client.call('list', home)).value)).toEqual({ bookings: [{ id: mine.id, label: 'Mine' }], total: 1 })
    expect(await client.call('list', other)).toMatchObject({ outcome: 'not_found' })
    expect(await client.call('add', other, { label: 'Pushed in', places: 1 })).toMatchObject({ outcome: 'not_found' })

    // The other workspace's row, by its real id, through the workspace they are in.
    expect(await client.call('change', home, { id: theirs.id, places: 5 })).toMatchObject({ outcome: 'not_found' })
    expect(await client.call('remove', home, { id: theirs.id })).toMatchObject({ outcome: 'not_found' })
    expect(await bookingsIn(database.db, other.id)).toEqual([theirs])
  })

  it('keeps two workspaces the person is in apart', async () => {
    const { app, person, home, other } = await extensionWorld(database.db, 'ext-both')
    await addMembership(database.db, other.id, person.accountId, 'editor')
    const mine = await addBooking(database.db, home.id, 'Home')
    const theirs = await addBooking(database.db, other.id, 'Other')
    const client = await clientFor(database.db, app, credential, person, [home, other])

    expect(listSchema.parse((await client.call('list', home)).value).bookings).toEqual([{ id: mine.id, label: 'Home' }])
    expect(listSchema.parse((await client.call('list', other)).value).bookings).toEqual([{ id: theirs.id, label: 'Other' }])
    expect(await client.call('remove', home, { id: theirs.id })).toMatchObject({ outcome: 'not_found' })
    expect(await bookingsIn(database.db, other.id)).toHaveLength(1)
  })

  it('adds, changes and removes a booking, each with an audit entry by the caller', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-write')
    const client = await clientFor(database.db, app, credential, person, [home])
    const before = (await auditEntriesIn(database.db, home.id)).length
    const added = z.object({ id: z.string() }).parse((await client.call('add', home, { label: 'Room 1', places: 2 })).value)

    expect(await client.call('change', home, { id: added.id, places: 3 })).toMatchObject({ outcome: 'ok', value: { id: added.id, places: 3 } })
    expect(await client.call('remove', home, { id: added.id })).toMatchObject({ outcome: 'ok' })

    const entries = (await auditEntriesIn(database.db, home.id)).slice(before)
    const surface = credential === 'a session cookie' ? 'ui' : credential === 'an API key on REST' ? 'api' : 'mcp'
    const actorKind = credential === 'a session cookie' ? 'account' : credential === 'an OAuth connection' ? 'oauth_grant' : 'api_key'

    expect(entries.map(({ details }) => details)).toEqual(['booking_added', 'booking_changed', 'booking_removed'].map((action) => ({ extension: 'bookings', action })))

    for (const entry of entries) {
      expect(entry).toMatchObject({ action: 'extension.changed', targetType: 'extension_item', targetId: added.id, surface, actorKind, actorAccountId: person.accountId })
    }
  })

  it('lets a viewer read and refuses their every write', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-viewer', 'viewer')
    const kept = await addBooking(database.db, home.id, 'Kept')
    const client = await clientFor(database.db, app, credential, person, [home])

    expect(await client.call('list', home)).toMatchObject({ outcome: 'ok' })
    expect(await client.call('add', home, { label: 'New', places: 1 })).toMatchObject({ outcome: 'forbidden' })
    expect(await client.call('change', home, { id: kept.id, places: 2 })).toMatchObject({ outcome: 'forbidden' })
    expect(await client.call('remove', home, { id: kept.id })).toMatchObject({ outcome: 'forbidden' })
    expect(await bookingsIn(database.db, home.id)).toEqual([kept])
  })

  it('undoes the change when its audit entry fails', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-auditfail')
    const client = await clientFor(database.db, app, credential, person, [home])
    const restore = await failAuditEntries(database.db, { workspaceId: home.id, action: 'extension.changed' })

    try {
      expect(await client.call('add', home, { label: 'Unaudited', places: 1 })).toMatchObject({ outcome: 'internal_error' })
    } finally {
      await restore()
    }

    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })

  it('answers with the extension’s own refusals, and lets a booking name only a record of its workspace', async () => {
    const { app, person, home, homeRecord: mine, other, otherRecord: theirs } = await extensionWorld(database.db, 'ext-refusals')
    await addMembership(database.db, other.id, person.accountId, 'editor')
    const client = await clientFor(database.db, app, credential, person, [home, other])

    expect(await client.call('add', home, { label: 'For mine', places: 1, record_id: mine.id })).toMatchObject({ outcome: 'ok', value: { record_id: mine.id } })
    expect(await client.call('add', home, { label: 'For mine', places: 1 })).toMatchObject({ outcome: 'label_taken' })
    expect(await client.call('add', home, { label: 'For theirs', places: 1, record_id: theirs.id })).toMatchObject({ outcome: 'record_missing' })
    expect((await bookingsIn(database.db, home.id)).map((row) => row.label)).toEqual(['For mine'])
  })

  it('refuses input the operation does not take, the same way on both surfaces', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-input')
    const client = await clientFor(database.db, app, credential, person, [home])

    for (const args of [{ label: 'Nul \u0000', places: 1 }, { label: 'None', places: 0 }, { label: 'Half \ud800', places: 1 }, { label: 'Too many', places: 3_000_000_000 }, { label: 'Text', places: '2' }, { label: 'Extra', places: 1, workspaceId: 'elsewhere' }, { places: 1 }]) {
      expect(await client.call('add', home, args), JSON.stringify(args)).toMatchObject({ outcome: 'invalid_input' })
    }

    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })
})

/** An extension whose write runs `during` after its change and before the commit. */
function pausingExtension(steps: { readonly before?: () => Promise<void>; readonly during?: () => void }): Extension {
  return defineExtension({
    namespace: 'pausing',
    tables: [fixtureBooking],
    createServices: () => null,
    operations: () => [
      defineOperation({
        name: 'add',
        access: 'write',
        route: { method: 'POST', path: '/bookings' },
        input: { label: z.string() },
        tool: { title: 'Add', description: 'Adds a booking.' },
        run: async ({ data }, { label }) => {
          await steps.before?.()

          return data.write({ action: 'booking_added', targetId: (id: string) => id }, async (tx) => {
            const [row] = await tx.insert(fixtureBooking, { id: randomUUID(), label, places: 1, sources: [] })
            steps.during?.()

            return { kind: 'ok', value: row?.id ?? '' }
          })
        },
      }),
    ],
  })
}

const pausingPath = (workspace: TestWorkspace) => `/v1/ext/pausing/workspaces/${workspace.slug}/bookings`

describe('a role lowered while an operation runs', () => {
  it.each(CREDENTIALS)('stops the write of %s', async (credential) => {
    let accountId = ''
    const lower = async () => {
      await database.db.update(workspaceMember).set({ role: 'viewer' }).where(eq(workspaceMember.userId, accountId))
    }
    const { app, person, home } = await extensionWorld(database.db, 'ext-lowered', 'editor', [pausingExtension({ before: lower })])
    accountId = person.accountId
    const body = { label: 'Too late' }
    const send = async (): Promise<Answer> => {
      switch (credential) {
        case 'a session cookie':
          return restAnswer(await app.request(pausingPath(home), as(person, { method: 'POST', body })))
        case 'an API key on REST':
          return restAnswer(await app.request(pausingPath(home), { method: 'POST', headers: bearer((await keyOf(database.db, person)).secret), body: JSON.stringify(body) }))
        case 'an API key on MCP':
          return toolAnswer(await callTool(app, (await keyOf(database.db, person)).secret, 'ext_pausing_add', { workspace_id: home.id, ...EXTENSION_PROVENANCE, ...body }))
        case 'an OAuth connection': {
          const { tokens } = await connectClient(app, person, { workspaceIds: [home.id], access: 'write' })

          return toolAnswer(await callTool(app, tokens.access_token, 'ext_pausing_add', { workspace_id: home.id, ...EXTENSION_PROVENANCE, ...body }))
        }
      }
    }

    expect(await send()).toMatchObject({ outcome: 'forbidden' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })
})

describe('a request cancelled before its write commits', () => {
  it('leaves nothing behind on REST', async () => {
    const controller = new AbortController()
    const { app, person, home } = await extensionWorld(database.db, 'ext-abort-rest', 'editor', [pausingExtension({ during: () => controller.abort() })])
    const response = await app.request(pausingPath(home), { ...as(person, { method: 'POST', body: { label: 'Gone' } }), signal: controller.signal })

    expect(response.status).toBe(408)
    expect(await response.json()).toEqual({ error: 'cancelled' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.action === 'extension.changed')).toEqual([])
  })

  it('leaves nothing behind on MCP', async () => {
    const controller = new AbortController()
    const { logger, lines } = createRecordingLogger()
    const { app, person, home } = await extensionWorld(database.db, 'ext-abort-mcp', 'editor', [pausingExtension({ during: () => controller.abort() })], logger)
    const { secret } = await keyOf(database.db, person)
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ext_pausing_add', arguments: { workspace_id: home.id, ...EXTENSION_PROVENANCE, label: 'Gone' } } }

    await app.request('/mcp', { method: 'POST', headers: mcpBearer(secret), body: JSON.stringify(call), signal: controller.signal })
    // The client is answered first, so wait for the call's own log line.
    await vi.waitFor(() => expect(lines.some((line) => line.includes('ext_pausing_add') && line.includes('refused'))).toBe(true))

    expect(await bookingsIn(database.db, home.id)).toEqual([])
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.action === 'extension.changed')).toEqual([])
  })
})

describe('the routes of an extension', () => {
  it('read one booking by id in its own workspace only, for a session and for a key', async () => {
    const { app, person, home, other } = await extensionWorld(database.db, 'ext-by-id')
    const mine = await addBooking(database.db, home.id, 'Mine')
    const theirs = await addBooking(database.db, other.id, 'Theirs')
    const { secret } = await keyOf(database.db, person)
    const read = (workspace: TestWorkspace, id: string) =>
      Promise.all([as(person), { headers: bearer(secret) }].map(async (init) => restAnswer(await app.request(`${bookingsPath(workspace)}/${id}`, init))))
    const notFound = { outcome: 'not_found', value: { error: 'not_found' } }

    expect(await read(home, mine.id)).toMatchObject([{ value: { label: 'Mine' } }, { value: { label: 'Mine' } }])
    expect(await read(home, theirs.id)).toEqual([notFound, notFound])
    expect(await read(other, theirs.id)).toEqual([notFound, notFound])

    // In both workspaces now, and still one at a time.
    await addMembership(database.db, other.id, person.accountId, 'viewer')
    expect(await read(other, theirs.id)).toMatchObject([{ value: { label: 'Theirs' } }, { value: { label: 'Theirs' } }])
    expect(await read(home, theirs.id)).toEqual([notFound, notFound])
  })

  it('and tools refuse a write with a viewer key, though its person is an editor', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-viewer-key')
    const { secret } = await keyOf(database.db, person, 'viewer')
    const body = { label: 'By a viewer key', places: 1 }

    expect((await app.request(bookingsPath(home), { headers: bearer(secret) })).status).toBe(200)
    expect(await restAnswer(await app.request(bookingsPath(home), { method: 'POST', headers: bearer(secret), body: JSON.stringify(body) }))).toMatchObject({ outcome: 'forbidden' })
    expect(await mcpClient(app, secret).call('list', home)).toMatchObject({ outcome: 'ok' })
    expect(await mcpClient(app, secret).call('add', home, body)).toMatchObject({ outcome: 'forbidden' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })

  it('need a session or a key, and refuse a revoked key', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-401')
    const { id, secret } = await keyOf(database.db, person)

    expect((await app.request(bookingsPath(home))).status).toBe(401)
    expect((await app.request(bookingsPath(home), { headers: bearer(secret) })).status).toBe(200)
    okValue(await testApiKeyService(database.db).revokeMine(callerOf(person), id))
    expect((await app.request(bookingsPath(home), { headers: bearer(secret) })).status).toBe(401)
    expect((await app.request(`${bookingsPath(home)}/no/such/route`)).status).toBe(401)
    expect((await app.request(`${bookingsPath(home)}/no/such/route`, as(person))).status).toBe(404)
  })

  it('refuse a cookie change from another origin, and let a key through without one', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-origin')
    const { secret } = await keyOf(database.db, person)
    const body = JSON.stringify({ label: 'From elsewhere', places: 1 })

    for (const origin of [{}, { origin: 'https://elsewhere.example' }, { origin: 'null' }]) {
      const response = await app.request(bookingsPath(home), { method: 'POST', headers: { cookie: person.cookie, 'content-type': 'application/json', ...origin }, body })

      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: 'forbidden_origin' })
    }

    expect(await bookingsIn(database.db, home.id)).toEqual([])
    expect((await app.request(bookingsPath(home), { method: 'POST', headers: bearer(secret), body })).status).toBe(200)
  })

  it('are never cached', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-cache')

    expect((await app.request(bookingsPath(home), as(person))).headers.get('cache-control')).toBe('no-store')
    expect((await app.request(`${BOOKINGS_PATH}/no-such-workspace/bookings`, as(person))).headers.get('cache-control')).toBe('no-store')
  })

  it('give each refusal its own status', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-status')
    const booking = await addBooking(database.db, home.id, 'Taken')
    const send = (path: string, method: string, body: Args) => app.request(`${bookingsPath(home)}${path}`, as(person, { method, body }))

    expect((await send('', 'POST', { label: 'Taken', places: 1 })).status).toBe(409)
    expect((await send('', 'POST', { label: 'New', places: 1, record_id: 'nothing' })).status).toBe(422)
    const tooMany = await send(`/${booking.id}`, 'PATCH', { places: 21 })
    expect(tooMany.status).toBe(422)
    expect(await tooMany.json()).toEqual({ error: 'too_many_places', issues: [{ path: 'places', message: 'At most 20' }] })
    expect((await send(`/${randomUUID()}`, 'PATCH', { places: 2 })).status).toBe(404)
    expect((await app.request(`${BOOKINGS_PATH}/Not%20a%20slug/bookings`, as(person))).status).toBe(404)
  })

  it('read numbers from the query string, and refuse what a parameter does not take', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-query')
    await addBooking(database.db, home.id, 'Small', 1)
    await addBooking(database.db, home.id, 'Large', 9)
    const list = (query: string) => app.request(`${bookingsPath(home)}?${query}`, as(person))

    expect(listSchema.parse(await (await list('min_places=5')).json())).toMatchObject({ bookings: [{ label: 'Large' }], total: 1 })
    expect(listSchema.parse(await (await list('limit=1')).json())).toMatchObject({ bookings: [{ label: 'Large' }], total: 2 })

    for (const query of ['min_places=many', 'min_places=', 'min_places=0x5', 'min_places=1e1', 'min_places=1.5', 'min_places=1&min_places=2', 'unknown=1', 'limit=101', 'min_places=%00', '%00=1', 'workspace_id=x']) {
      const response = await list(query)

      expect(response.status, query).toBe(400)
      expect(await response.json(), query).toMatchObject({ error: 'invalid_input' })
    }
  })

  it('answer 400 for a NUL in the path, and for an input sent in the path and again beside it', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-path')
    const booking = await addBooking(database.db, home.id, 'One')

    expect((await app.request(`${bookingsPath(home)}/${booking.id}`, as(person))).status).toBe(200)
    expect((await app.request(`${bookingsPath(home)}/a%00b`, as(person))).status).toBe(400)
    expect((await app.request(`${bookingsPath(home)}/${booking.id}?id=other`, as(person))).status).toBe(400)
    expect((await app.request(`${bookingsPath(home)}/${booking.id}`, as(person, { method: 'PATCH', body: { id: booking.id, places: 2 } }))).status).toBe(400)
  })

  it('say which source holds text no database can keep', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-surrogate')
    const refused = await app.request(bookingsPath(home), as(person, { method: 'POST', body: { label: 'A', places: 1, sources: ['TICKET-1', '\ud800'] } }))

    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'invalid_input', issues: [{ path: 'sources.1' }] })
  })

  it('take a JSON object of at most 64 KiB, or no body when the operation needs none', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-body')
    const booking = await addBooking(database.db, home.id, 'One')
    const post = (body: string) => app.request(bookingsPath(home), { ...as(person, { method: 'POST' }), body })

    const large = await post(JSON.stringify({ label: 'x'.repeat(64 * 1024), places: 1 }))
    expect(large.status).toBe(413)
    expect(await large.json()).toEqual({ error: 'too_large' })

    for (const body of ['not json', '[]', '"text"', 'null']) {
      const response = await post(body)

      expect(response.status, body).toBe(400)
      expect(await response.json(), body).toEqual({ error: 'invalid_request' })
    }

    expect((await app.request(`${bookingsPath(home)}/${booking.id}`, as(person, { method: 'DELETE' }))).status).toBe(200)
  })

  it('take a summary and sources when they are given, and check them', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-provenance')
    const add = (body: Args) => app.request(bookingsPath(home), as(person, { method: 'POST', body: { places: 1, ...body } }))

    expect((await add({ label: 'A', summary: ' Asked for it ', sources: ['TICKET-1'] })).status).toBe(200)
    expect((await add({ label: 'B' })).status).toBe(200)
    expect(await bookingsIn(database.db, home.id)).toMatchObject([
      { label: 'A', summary: 'Asked for it', sources: ['TICKET-1'] },
      { label: 'B', summary: null, sources: [] },
    ])

    for (const provenance of [{ summary: 5 }, { summary: '' }, { summary: 'a\u0000b' }, { sources: ['\ud800'] }, { sources: 'TICKET-1' }, { sources: [''] }]) {
      const refused = await add({ label: 'C', ...provenance })

      expect(refused.status, JSON.stringify(provenance)).toBe(400)
      expect(await refused.json()).toMatchObject({ error: 'invalid_input' })
    }
  })
})

const toolsSchema = z.object({
  result: z.object({
    tools: z.array(
      z.object({
        name: z.string(),
        inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).default([]), additionalProperties: z.literal(false) }),
        annotations: z.object({ readOnlyHint: z.boolean() }),
      }),
    ),
  }),
})

describe('the tools of an extension', () => {
  it('refuse sources no database can hold', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-mcp-surrogate')
    const { secret } = await keyOf(database.db, person)

    expect(await mcpClient(app, secret).call('add', home, { label: 'A', places: 1, sources: ['\ud800'] })).toMatchObject({ outcome: 'invalid_input' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })

  it('are listed with core’s arguments beside their own, and only for operations that ask for one', async () => {
    const { app, person } = await extensionWorld(database.db, 'ext-list')
    const { secret } = await keyOf(database.db, person)
    const response = await app.request('/mcp', { method: 'POST', headers: mcpBearer(secret), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
    const tools = toolsSchema.parse(await response.json()).result.tools.filter((tool) => tool.name.startsWith('ext_'))

    expect(tools.map((tool) => [tool.name, tool.annotations.readOnlyHint])).toEqual([
      ['ext_bookings_list', true],
      ['ext_bookings_add', false],
      ['ext_bookings_change', false],
      ['ext_bookings_remove', false],
    ])
    expect(tools[0]?.inputSchema).toMatchObject({ required: ['workspace_id'], properties: { min_places: { type: 'integer', minimum: 1 } } })
    expect(tools[1]?.inputSchema.required.toSorted()).toEqual(['change_summary', 'label', 'places', 'sources', 'workspace_id'])
  })

  it('refuse a write with no provenance, or a blank one, and keep the one given', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-mcp-provenance')
    const { secret } = await keyOf(database.db, person)
    const add = async (args: Args) => toolAnswer(await callTool(app, secret, 'ext_bookings_add', { workspace_id: home.id, places: 1, ...args }))

    expect((await add({ label: 'A' })).value).toMatch(/change_summary.*sources/su)
    expect((await add({ label: 'A', change_summary: 'Booked' })).value).toMatch(/sources/u)
    expect(await add({ label: 'A', change_summary: ' ', sources: ['TICKET-1'] })).toMatchObject({ outcome: 'provenance_required', value: expect.stringContaining('change_summary: ') })
    expect(await add({ label: 'A', change_summary: 'Booked', sources: [] })).toMatchObject({ outcome: 'provenance_required' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])

    expect(await add({ label: 'A', ...EXTENSION_PROVENANCE })).toMatchObject({ outcome: 'ok' })
    expect(await bookingsIn(database.db, home.id)).toMatchObject([{ summary: 'Booked as asked', sources: ['TICKET-1'] }])
  })

  it('refuse a write over a connection approved for reading, and let it read', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-readonly')
    const { tokens } = await connectClient(app, person, { workspaceIds: [home.id], access: 'read' })
    const client = mcpClient(app, tokens.access_token)

    expect(await client.call('list', home)).toMatchObject({ outcome: 'ok' })
    expect(await client.call('add', home, { label: 'A', places: 1 })).toMatchObject({ outcome: 'insufficient_scope' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })

  it('reach only the workspaces ticked on a connection', async () => {
    const { app, person, home, other } = await extensionWorld(database.db, 'ext-ticked')
    await addMembership(database.db, other.id, person.accountId, 'editor')
    const client = await clientFor(database.db, app, 'an OAuth connection', person, [home])

    expect(await client.call('list', home)).toMatchObject({ outcome: 'ok' })
    expect(await client.call('list', other)).toMatchObject({ outcome: 'not_found' })
  })
})

/** An extension of odd operations, to see what core does with each. */
const oddExtension = defineExtension({
  namespace: 'odd',
  tables: [],
  createServices: (core) => core,
  operations: (core) => [
    defineOperation({
      name: 'undeclared',
      access: 'read',
      route: { method: 'GET', path: '/undeclared' },
      input: {},
      tool: { title: 'Undeclared', description: 'Refuses with a code it does not declare.' },
      // @ts-expect-error The types refuse a code the operation does not declare.
      run: () => Promise.resolve({ kind: 'refused', refusal: 'alex_example_is_away' }),
    }),
    defineOperation({
      name: 'big',
      access: 'read',
      route: { method: 'GET', path: '/big' },
      input: {},
      tool: { title: 'Big', description: 'Answers with a value JSON cannot hold.' },
      run: () => Promise.resolve({ kind: 'ok', value: 1n }),
    }),
    defineOperation({ name: 'nothing', access: 'read', route: { method: 'GET', path: '/nothing' }, input: {}, run: () => Promise.resolve({ kind: 'ok', value: undefined }) }),
    // Declared before the fixed path it could hide.
    defineOperation({ name: 'by_id', access: 'read', route: { method: 'GET', path: '/items/:id' }, input: { id: z.string() }, run: (_context, { id }) => Promise.resolve({ kind: 'ok', value: { id } }) }),
    defineOperation({ name: 'today', access: 'read', route: { method: 'GET', path: '/items/today' }, input: {}, run: () => Promise.resolve({ kind: 'ok', value: 'today' }) }),
    defineOperation({
      name: 'query',
      access: 'read',
      route: { method: 'GET', path: '/query' },
      input: { open: z.boolean().optional(), sizes: z.array(z.number()).optional(), day: z.enum(['mon', 'tue']).default('mon') },
      run: (_context, input) => Promise.resolve({ kind: 'ok', value: input }),
    }),
    defineOperation({
      name: 'owners',
      access: 'read',
      role: 'owner',
      route: { method: 'GET', path: '/owners' },
      input: {},
      run: ({ workspace }) => Promise.resolve({ kind: 'ok', value: workspace.role }),
    }),
    defineOperation({
      name: 'make_person',
      access: 'write',
      route: { method: 'POST', path: '/people' },
      input: { title: z.string() },
      run: async ({ caller, provenance }, { title }) => {
        const made = await core.records.create(caller, { type: 'person', title, status: 'active', body: '', classification: 'personal_information', fields: { email: `${randomUUID()}@example.com` }, ...provenance })

        return made.kind === 'ok' ? { kind: 'ok', value: { id: made.value.id } } : { kind: 'refused', refusal: made.refusal, issues: made.issues }
      },
    }),
    defineOperation({
      name: 'sneak_person',
      access: 'read',
      route: { method: 'GET', path: '/sneak' },
      input: {},
      run: async ({ caller }) => {
        await core.records.create(caller, { type: 'person', title: 'Sneaked in', status: 'active', body: '', classification: 'personal_information', fields: { email: `${randomUUID()}@example.com` } })

        return { kind: 'ok', value: null }
      },
    }),
    defineOperation({
      name: 'forge',
      access: 'write',
      route: { method: 'POST', path: '/forge' },
      input: { account_id: z.string() },
      run: async (_context, { account_id: id }) => {
        // @ts-expect-error Only core makes a caller.
        const found = await core.records.get({ actor: { kind: 'account', account: { id, name: 'Someone else', email: 'x@example.com' } }, surface: 'ui' }, 'any-record')

        return { kind: 'ok', value: found }
      },
    }),
    defineOperation({
      name: 'sneak_write',
      access: 'read',
      route: { method: 'GET', path: '/sneak-write' },
      input: {},
      // The types hide `write` from a read. This is what code without them could do.
      run: async ({ data }) => ({ kind: 'ok', value: 'write' in data && typeof data.write === 'function' ? await data.write({ action: 'sneaked', targetId: 'x' }, () => Promise.resolve({ kind: 'ok', value: 'wrote' })) : 'no write' }),
    }),
  ],
})

const oddPath = (workspace: TestWorkspace, path: string) => `/v1/ext/odd/workspaces/${workspace.slug}${path}`

describe('what core does with an operation’s answer', () => {
  it('treats an undeclared refusal and a value JSON cannot hold as failures, and logs neither the code nor the value', async () => {
    const { logger, lines } = createRecordingLogger()
    const { app, person, home } = await extensionWorld(database.db, 'ext-odd', 'editor', [oddExtension], logger)
    const { secret } = await keyOf(database.db, person)

    for (const name of ['undeclared', 'big']) {
      const response = await app.request(oddPath(home, `/${name}`), as(person))

      expect(response.status, name).toBe(500)
      expect(await response.json(), name).toEqual({ error: 'internal_error' })
      expect(await toolAnswer(await callTool(app, secret, `ext_odd_${name}`, { workspace_id: home.id })), name).toEqual({ outcome: 'internal_error', value: 'internal_error' })
    }

    expect(lines.join('\n')).toContain('operation \\"undeclared\\", answered with a refusal it does not declare')
    expect(lines.join('\n')).not.toContain('alex_example')
  })

  it('sends null for no value', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-null', 'viewer', [oddExtension])

    expect(await (await app.request(oddPath(home, '/nothing'), as(person))).json()).toBeNull()
  })

  it('reaches a fixed path before a parameter, whatever the order they were declared in', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-order', 'viewer', [oddExtension])

    expect(await (await app.request(oddPath(home, '/items/today'), as(person))).json()).toBe('today')
    expect(await (await app.request(oddPath(home, '/items/other'), as(person))).json()).toEqual({ id: 'other' })
  })

  it('reads booleans, lists and defaults from the query string', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-kinds', 'viewer', [oddExtension])
    const query = async (text: string) => (await app.request(oddPath(home, `/query?${text}`), as(person))).json()

    expect(await query('')).toEqual({ day: 'mon' })
    expect(await query('open=false&sizes=1&sizes=-2.5&day=tue')).toEqual({ open: false, sizes: [1, -2.5], day: 'tue' })
    expect(await query('sizes=3')).toEqual({ sizes: [3], day: 'mon' })
    expect(await query('open=yes')).toMatchObject({ error: 'invalid_input' })
    expect(await query('sizes=1&sizes=two')).toMatchObject({ error: 'invalid_input' })
  })

  it('keeps an owner’s operation for owners, and never for their key', async () => {
    const owner = await extensionWorld(database.db, 'ext-owner', 'owner', [oddExtension])
    const editor = await extensionWorld(database.db, 'ext-notowner', 'editor', [oddExtension])

    expect((await owner.app.request(oddPath(owner.home, '/owners'), as(owner.person))).status).toBe(200)
    expect((await owner.app.request(oddPath(owner.home, '/owners'), { headers: bearer((await keyOf(database.db, owner.person)).secret) })).status).toBe(403)
    expect((await editor.app.request(oddPath(editor.home, '/owners'), as(editor.person))).status).toBe(403)
  })
})

it('gives an operation declared read no way to write its tables', async () => {
  const { logger, lines } = createRecordingLogger()
  const { app, person, home } = await extensionWorld(database.db, 'ext-sneak-write', 'editor', [oddExtension], logger)

  expect((await app.request(oddPath(home, '/sneak-write'), as(person))).status).toBe(500)
  expect(lines.join('\n')).toContain('tried to write in an operation declared')
})

describe('core’s services in an extension', () => {
  it('write a record as the caller, with its revision, provenance and audit entry', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-record', 'editor', [oddExtension])
    const response = await app.request(oddPath(home, '/people'), as(person, { method: 'POST', body: { title: 'New Person', summary: 'Started today', sources: ['HR-1'] } }))
    expect(response.status, await response.clone().text()).toBe(200)
    const made = z.object({ id: z.string() }).parse(await response.json())
    const history = await app.request(`/v1/workspaces/${home.slug}/records/${made.id}/revisions`, as(person))

    expect(await history.text()).toContain('Started today')
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.targetId === made.id).map((entry) => entry.action)).toEqual(['record.created'])
  })

  it('refuse a write in an operation declared read, which any page could start with a link', async () => {
    const { app, person, home } = await extensionWorld(database.db, 'ext-sneak', 'editor', [oddExtension])

    expect((await app.request(oddPath(home, '/sneak'), as(person))).status).toBe(500)
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.actorAccountId === person.accountId)).toEqual([])
  })

  it('refuse a caller the extension made up', async () => {
    const { logger, lines } = createRecordingLogger()
    const { app, person, home } = await extensionWorld(database.db, 'ext-forge', 'editor', [oddExtension], logger)

    expect((await app.request(oddPath(home, '/forge'), as(person, { method: 'POST', body: { account_id: person.accountId } }))).status).toBe(500)
    expect(lines.join('\n')).toContain('context.caller')
  })
})

/** Links a record of the operation's workspace to a target, as an instance's own code would. */
const linkingExtension = defineExtension({
  namespace: 'linking',
  tables: [],
  createServices: (core) => core,
  operations: (core) => [
    defineOperation({
      name: 'link',
      access: 'write',
      route: { method: 'POST', path: '/links' },
      input: { source_id: z.string(), target_id: z.string() },
      tool: { title: 'Link', description: 'Links a person to a project.' },
      run: async ({ caller, provenance }, { source_id: sourceId, target_id: targetId }) => {
        const made = await core.links.create(caller, sourceId, { targetId, kind: 'works_on', ...provenance })

        // Only codes both sides know are expected here. Any other fails the test as an internal error.
        return made.kind === 'ok'
          ? { kind: 'ok', value: made.value }
          : { kind: 'refused', refusal: made.refusal === 'not_found' || made.refusal === 'forbidden' ? made.refusal : 'invalid_input', issues: made.issues }
      },
    }),
  ],
})

describe('a link an extension makes to a record in another workspace', () => {
  /** A person who may write in `home`, and a project in `other` made by someone who works there. */
  async function linkWorld(label: string) {
    const world = await extensionWorld(database.db, label, 'editor', [linkingExtension])
    const resident = await signInPerson(database.db, world.app, `${label}-resident`)
    await addMembership(database.db, world.other.id, resident.accountId, 'editor')
    const made = await world.app.request(
      `/v1/workspaces/${world.other.slug}/records`,
      as(resident, { method: 'POST', body: { type: 'project', title: 'Hidden orchard', status: 'active', ownerId: world.otherRecord.id, body: '', fields: {} } }),
    )
    const text = await made.text()
    expect(made.status, text).toBe(201)
    const project = z.object({ record: z.object({ id: z.string() }) }).parse(JSON.parse(text)).record
    const link = (targetId: string) => world.app.request(`/v1/ext/linking/workspaces/${world.home.slug}/links`, as(world.person, { method: 'POST', body: { source_id: world.homeRecord.id, target_id: targetId } }))
    const coreLink = (targetId: string) =>
      world.app.request(`/v1/workspaces/${world.home.slug}/records/${world.homeRecord.id}/links`, as(world.person, { method: 'POST', body: { targetId, kind: 'works_on' } }))
    const linksOf = async () => (await world.app.request(`/v1/workspaces/${world.home.slug}/records/${world.homeRecord.id}/links`, as(world.person))).text()

    return { ...world, project, link, coreLink, linksOf }
  }

  it('is made when the person reaches that workspace, as in core, even as a viewer', async () => {
    const { other, person, project, link, linksOf } = await linkWorld('ext-link-reach')
    await addMembership(database.db, other.id, person.accountId, 'viewer')

    const response = await link(project.id)

    expect(response.status, await response.clone().text()).toBe(200)
    expect(await linksOf()).toContain('Hidden orchard')
  })

  it('is refused when they do not, exactly as core refuses a record that does not exist, on both surfaces', async () => {
    const { app, person, home, homeRecord, other, project, link, coreLink, linksOf } = await linkWorld('ext-link-hidden')
    const before = await auditEntriesIn(database.db, home.id)
    const hidden = await link(project.id)
    const missing = await link(randomUUID())
    const body = await hidden.text()

    expect(hidden.status).toBe(404)
    expect(body).toBe(await missing.text())
    expect((await coreLink(project.id)).status).toBe(404)
    expect(body).not.toContain('Hidden orchard')
    expect(body).not.toContain(other.slug)

    const { secret } = await keyOf(database.db, person)
    const tool = async (targetId: string) => toolAnswer(await callTool(app, secret, 'ext_linking_link', { workspace_id: home.id, source_id: homeRecord.id, target_id: targetId, ...EXTENSION_PROVENANCE }))
    const answered = await tool(project.id)
    expect(answered).toMatchObject({ outcome: 'not_found' })
    expect(answered).toEqual(await tool(randomUUID()))

    expect(await linksOf()).not.toContain('Hidden orchard')
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.action.startsWith('link.') || entry.action.startsWith('record_link.'))).toEqual(before.filter((entry) => entry.action.startsWith('link.') || entry.action.startsWith('record_link.')))
  })
})
