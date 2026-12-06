import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { RECORD_TYPES } from '../records/registry.ts'
import { createRecordService } from '../services/records.ts'
import { createTestApp, testApiKeyService, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpie } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller, testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { KELPIE_REQUEST_MAX_BYTES } from './kelpieConnections.ts'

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

const KEY = 'kp_live_example_key_1234'
const ADDRESS = 'https://au.kelpiecrm.com'

const kelpieSchema = z
  .object({
    status: z.enum(['working', 'failing', 'disconnected']),
    baseUrl: z.string().nullable(),
    keyLastFour: z.string().nullable(),
    kelpieWorkspace: z.object({ id: z.string(), name: z.string() }).strict().nullable(),
    lastError: z.string().nullable(),
    lastCheckedAt: z.iso.datetime().nullable(),
    webhookStatus: z.enum(['registered', 'failing', 'none']),
    webhookFailure: z.string().nullable(),
  })
  .strict()
const oneKelpieSchema = z.object({ kelpie: kelpieSchema }).strict()
const errorSchema = z.object({ error: z.string() }).strict()

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly owner: SignedInPerson
  readonly editor: SignedInPerson
  readonly outsider: SignedInPerson
}

function kelpiePath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/kelpie${suffix}`
}

/** An app whose Kelpie checks go to a fake Kelpie. Signs in the people one at a time: each sign-in stubs Google's token endpoint. */
async function world(label: string, fake: FakeKelpie): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes, undefined, undefined, undefined, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const workspace = await createTestWorkspace(database.db, label)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, editor.accountId, 'editor')

  return { app, workspace, owner, editor, outsider }
}

const connectBody = { baseUrl: ADDRESS, apiKey: KEY }

function putAs(person: SignedInPerson, body: unknown): RequestInit {
  return as(person, { method: 'PUT', body })
}

describe('the Kelpie connection routes', () => {
  it('shows an owner a disconnected connection before one is made', async () => {
    const w = await world('route-empty', fakeKelpie())
    const response = await w.app.request(kelpiePath(w.workspace.slug), as(w.owner))

    expect(response.status).toBe(200)
    expect(oneKelpieSchema.parse(await response.json()).kelpie).toEqual({
      status: 'disconnected',
      baseUrl: null,
      keyLastFour: null,
      kelpieWorkspace: null,
      lastError: null,
      lastCheckedAt: null,
      webhookStatus: 'none',
      webhookFailure: null,
    })
  })

  it('connects with PUT, checks the key, and answers with the working connection and never the key', async () => {
    const fake = fakeKelpie()
    const w = await world('route-connect', fake)
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, connectBody))
    const text = await response.text()
    const body = oneKelpieSchema.parse(JSON.parse(text))

    expect(response.status).toBe(200)
    expect(text).not.toContain(KEY)
    expect(body.kelpie).toMatchObject({ status: 'working', baseUrl: ADDRESS, keyLastFour: '1234', kelpieWorkspace: FAKE_KELPIE_WORKSPACE, lastError: null })
    expect(fake.calls.every((call) => call.authorization === `Bearer ${KEY}`)).toBe(true)
  })

  it('answers a key Kelpie refuses with 200 and the failure, because the key is saved', async () => {
    const w = await world('route-refused', fakeKelpie({ mcpStatus: 401 }))
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, connectBody))

    expect(response.status).toBe(200)
    expect(oneKelpieSchema.parse(await response.json()).kelpie).toMatchObject({ status: 'failing', keyLastFour: '1234', kelpieWorkspace: null })
  })

  it('answers an editor with 403, and an account the workspace does not reach with 404', async () => {
    const w = await world('route-roles', fakeKelpie())

    const editor = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.editor, connectBody))
    expect(editor.status).toBe(403)
    expect(errorSchema.parse(await editor.json())).toEqual({ error: 'forbidden' })

    const outsider = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.outsider, connectBody))
    expect(outsider.status).toBe(404)
    expect(errorSchema.parse(await outsider.json())).toEqual({ error: 'not_found' })
  })

  it('refuses an address that is not Kelpie Cloud with 400, before Kelpie is called', async () => {
    const fake = fakeKelpie()
    const w = await world('route-address', fake)
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, { baseUrl: 'http://au.kelpiecrm.com', apiKey: KEY }))

    expect(response.status).toBe(400)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'invalid_address' })
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses a key of the wrong shape with 400', async () => {
    const w = await world('route-key-shape', fakeKelpie())
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, { baseUrl: ADDRESS, apiKey: 'sk_live_not_kelpie' }))

    expect(response.status).toBe(400)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'invalid_key' })
  })

  it('refuses a body with an extra field with 400 invalid_request', async () => {
    const w = await world('route-extra', fakeKelpie())
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, { ...connectBody, workspace: 'other' }))

    expect(response.status).toBe(400)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'invalid_request' })
  })

  it('refuses a body over the size limit with 413, before it is read', async () => {
    const w = await world('route-large', fakeKelpie())
    const response = await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, { baseUrl: ADDRESS, apiKey: 'a'.repeat(KELPIE_REQUEST_MAX_BYTES) }))

    expect(response.status).toBe(413)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'too_large' })
  })

  it('answers a request without a session cookie with 401, even when it carries a request origin', async () => {
    const fake = fakeKelpie()
    const w = await world('route-no-cookie', fake)
    const response = await w.app.request(kelpiePath(w.workspace.slug), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url },
      body: JSON.stringify(connectBody),
    })

    expect(response.status).toBe(401)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'unauthenticated' })
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses a change that comes from another origin with 403', async () => {
    const w = await world('route-origin', fakeKelpie())
    const response = await w.app.request(kelpiePath(w.workspace.slug), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: w.owner.cookie, origin: 'https://evil.example' },
      body: JSON.stringify(connectBody),
    })

    expect(response.status).toBe(403)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'forbidden_origin' })
  })

  it('tests a saved key with POST, and refuses a test when no key is saved with 409', async () => {
    const w = await world('route-test', fakeKelpie())

    const none = await w.app.request(kelpiePath(w.workspace.slug, '/test'), as(w.owner, { method: 'POST' }))
    expect(none.status).toBe(409)
    expect(errorSchema.parse(await none.json())).toEqual({ error: 'not_connected' })

    await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, connectBody))
    const tested = await w.app.request(kelpiePath(w.workspace.slug, '/test'), as(w.owner, { method: 'POST' }))

    expect(tested.status).toBe(200)
    expect(oneKelpieSchema.parse(await tested.json()).kelpie).toMatchObject({ status: 'working', keyLastFour: '1234' })
  })

  it('disconnects with DELETE, keeps the address, and drops the key', async () => {
    const w = await world('route-disconnect', fakeKelpie())
    await w.app.request(kelpiePath(w.workspace.slug), putAs(w.owner, connectBody))
    const response = await w.app.request(kelpiePath(w.workspace.slug), as(w.owner, { method: 'DELETE' }))

    expect(response.status).toBe(200)
    expect(oneKelpieSchema.parse(await response.json()).kelpie).toMatchObject({ status: 'disconnected', baseUrl: ADDRESS, keyLastFour: null })
  })

  it('answers an unknown workspace with 404', async () => {
    const w = await world('route-unknown', fakeKelpie())
    const response = await w.app.request(kelpiePath('no-such-workspace'), as(w.owner))

    expect(response.status).toBe(404)
    expect(errorSchema.parse(await response.json())).toEqual({ error: 'not_found' })
  })
})

const memberMatchesSchema = z
  .object({
    matches: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('not_connected') }).strict(),
      z.object({ kind: z.literal('unavailable'), reason: z.string(), message: z.string() }).strict(),
      z
        .object({
          kind: z.literal('read'),
          kelpieWorkspaceName: z.string().nullable(),
          people: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
          members: z.array(z.object({ name: z.string(), email: z.string().nullable(), role: z.string().nullable() }).strict()),
          ambiguous: z.array(z.object({ email: z.string(), members: z.array(z.object({ name: z.string(), email: z.string().nullable(), role: z.string().nullable() }).strict()) }).strict()),
        })
        .strict(),
    ]),
  })
  .strict()

const personKelpieSchema = z
  .object({
    kelpie: z.array(
      z
        .object({
          workspace: z.object({ slug: z.string(), name: z.string() }).strict(),
          kelpieWorkspaceName: z.string().nullable(),
          match: z.object({ kind: z.string() }).passthrough(),
        })
        .strict(),
    ),
  })
  .passthrough()

interface MatchWorld extends World {
  readonly person: { readonly id: string; readonly name: string; readonly email: string }
}

/**
 * A world whose workspace is connected to a fake Kelpie, with a current
 * Person in the person directory. The owner is a viewer of the directory, so
 * they can open the Person's page.
 */
async function matchWorld(label: string, fake: FakeKelpie): Promise<MatchWorld> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, RECORD_TYPES, undefined, undefined, undefined, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const workspace = await createTestWorkspace(database.db, label)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, editor.accountId, 'editor')
  const directory = await ensureDirectoryWorkspace(database.db)
  const writer = await recordCaller(database.db, `${label}-writer`)
  await addMembership(database.db, directory.id, writer.actor.account.id, 'owner')
  await addMembership(database.db, directory.id, owner.accountId, 'viewer')

  const email = uniqueEmail(`${label}-person`)
  const name = `Person ${label}`
  const records = createRecordService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
  const created = okValue(
    await records.create(writer, directory.slug, {
      type: 'person',
      title: name,
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      classification: 'personal_information',
      fields: { email },
    }),
  )

  expect((await app.request(kelpiePath(workspace.slug), putAs(owner, connectBody))).status).toBe(200)

  return { app, workspace, owner, editor, outsider, person: { id: created.id, name, email } }
}

describe('matching Persons to Kelpie users through the routes (VEL-561)', () => {
  it('lists an owner the unmatched Persons by id and name, and the unmatched Kelpie members', async () => {
    const w = await matchWorld('route-matches', fakeKelpie({ members: [{ id: 'mem_1', name: 'Stranger', email: 'stranger@example.com', role: 'member' }] }))
    const response = await w.app.request(kelpiePath(w.workspace.slug, '/member-matches'), as(w.owner))
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')

    const { matches } = memberMatchesSchema.parse(JSON.parse(text))

    expect(matches).toMatchObject({ kind: 'read', kelpieWorkspaceName: FAKE_KELPIE_WORKSPACE.name, members: [{ name: 'Stranger', email: 'stranger@example.com', role: 'member' }] })
    expect(matches.kind === 'read' ? matches.people : []).toContainEqual({ id: w.person.id, name: w.person.name })
    expect(text).not.toContain(w.person.email)
    expect(text).not.toContain(KEY)
  })

  it('answers an editor with 403, an account the workspace does not reach with 404, and an API key with 401', async () => {
    const fake = fakeKelpie()
    const w = await matchWorld('route-matches-refused', fake)
    const path = kelpiePath(w.workspace.slug, '/member-matches')

    expect((await w.app.request(path, as(w.editor))).status).toBe(403)
    expect((await w.app.request(path, as(w.outsider))).status).toBe(404)

    const keyOwner = await recordCaller(database.db, 'route-matches-refused-key')
    await addMembership(database.db, w.workspace.id, keyOwner.actor.account.id, 'owner')
    const created = await testApiKeyService(database.db).createMine(keyOwner, { name: 'Matches', role: 'editor' })

    if (created.kind !== 'ok') {
      throw new Error('The key was not created')
    }

    expect((await w.app.request(path, { headers: { authorization: `Bearer ${created.value.secret}` } })).status).toBe(401)
  })

  it("adds the Person's Kelpie match to their page", async () => {
    const w = await matchWorld('route-person-match', fakeKelpie())
    const matched = fakeKelpie({ members: [{ id: 'mem_1', name: 'Kelpie Person', email: w.person.email, role: 'admin' }] })
    const app = createTestApp(database.db, silentLogger, testAuthConfig, RECORD_TYPES, undefined, undefined, undefined, createKelpieClient({ fetch: matched.fetch, timeoutMs: 1_000 }))

    const response = await app.request(`/v1/people/${w.person.id}`, as(w.owner))

    expect(response.status).toBe(200)
    expect(personKelpieSchema.parse(await response.json()).kelpie).toContainEqual({
      workspace: { slug: w.workspace.slug, name: w.workspace.name },
      kelpieWorkspaceName: FAKE_KELPIE_WORKSPACE.name,
      match: { kind: 'matched', member: { name: 'Kelpie Person', role: 'admin' } },
    })
  })

  it('still answers the Person page when Kelpie fails, with the failure on that connection', async () => {
    const w = await matchWorld('route-person-down', fakeKelpie())
    const down = fakeKelpie({ membersStatus: 503 })
    const app = createTestApp(database.db, silentLogger, testAuthConfig, RECORD_TYPES, undefined, undefined, undefined, createKelpieClient({ fetch: down.fetch, timeoutMs: 1_000 }))

    const response = await app.request(`/v1/people/${w.person.id}`, as(w.owner))
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(personKelpieSchema.parse(JSON.parse(text)).kelpie.find((entry) => entry.workspace.slug === w.workspace.slug)?.match).toMatchObject({
      kind: 'unavailable',
      reason: 'kelpie_error',
    })
    expect(text).not.toContain(KEY)
  })
})
