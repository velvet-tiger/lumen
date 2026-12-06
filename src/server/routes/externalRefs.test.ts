import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { createTestApp, testApiKeyService, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { recordCaller, testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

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

const KEY = 'kp_live_route_reference_key_2468'
const ADDRESS = 'https://au.kelpiecrm.com'
const COMPANY = 'com_01J8ZQ3R9V6X'

const refSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    providerDisplayName: z.string(),
    objectType: z.string(),
    label: z.string(),
    externalId: z.string(),
    displayName: z.string(),
    summary: z.string().nullable(),
    status: z.string().nullable(),
    url: z.string(),
    goneAt: z.string().nullable(),
    refreshedAt: z.string(),
    createdAt: z.string(),
  })
  .strict()
const listSchema = z
  .object({
    refs: z.array(refSchema),
    declared: z.array(
      z
        .object({
          provider: z.string(),
          providerDisplayName: z.string(),
          objectType: z.string(),
          objectTypeDisplayName: z.string(),
          label: z.string(),
          limit: z.number().nullable(),
          searchable: z.boolean(),
          contacts: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict()
const changedSchema = z.object({ ref: refSchema, revision: z.number() }).strict()
const refreshedSchema = z.object({ ref: refSchema, result: z.enum(['refreshed', 'gone']) }).strict()
const createdRecordSchema = z.object({ record: z.object({ id: z.string(), revision: z.number() }) })

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  readonly outsider: SignedInPerson
  readonly noteId: string
}

function refsPath(slug: string, recordId: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records/${recordId}/external-refs${suffix}`
}

/** An app whose Kelpie answers as `options`, a connected workspace, and a note in it. People sign in one at a time. */
async function world(label: string, options: FakeKelpieOptions): Promise<World> {
  const client = createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 })
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes, undefined, undefined, undefined, client)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  const workspace = await createTestWorkspace(database.db, label)
  const directory = await ensureDirectoryWorkspace(database.db)
  await addMembership(database.db, workspace.id, editor.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')

  const connected = await app.request(`/v1/workspaces/${workspace.slug}/kelpie`, as(editor, { method: 'PUT', body: { baseUrl: ADDRESS, apiKey: KEY } }))
  expect(connected.status).toBe(200)

  const person = await app.request(
    `/v1/workspaces/${directory.slug}/records`,
    as(directoryOwner, { method: 'POST', body: { type: 'person', title: `Owner ${label}`, slug: `owner-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Engineer' } } }),
  )
  const personId = createdRecordSchema.parse(await person.json()).record.id
  const note = await app.request(
    `/v1/workspaces/${workspace.slug}/records`,
    as(editor, {
      method: 'POST',
      body: { type: 'test_note', title: 'Hosting', status: 'published', ownerId: personId, body: '', fields: { topic: 'hosting' }, classification: 'internal' },
    }),
  )
  expect(note.status).toBe(201)

  return { app, workspace, editor, viewer, outsider, noteId: createdRecordSchema.parse(await note.json()).record.id }
}

const records = { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting', summary: 'Our hosting provider' } }

async function addCompany(w: World, revision = 1): Promise<Response> {
  return w.app.request(
    refsPath(w.workspace.slug, w.noteId),
    as(w.editor, { method: 'POST', body: { provider: 'kelpie', address: `${ADDRESS}/companies/${COMPANY}` }, headers: { 'if-match': `"${revision}"` } }),
  )
}

describe('external reference routes', () => {
  it('answer 401 without a session', async () => {
    const w = await world('xref-route-signed-out', { records })
    const routes = [
      { path: refsPath(w.workspace.slug, w.noteId), method: 'GET' },
      { path: refsPath(w.workspace.slug, w.noteId), method: 'POST' },
      { path: refsPath(w.workspace.slug, w.noteId, `/${randomUUID()}`), method: 'DELETE' },
      { path: refsPath(w.workspace.slug, w.noteId, `/${randomUUID()}/refresh`), method: 'POST' },
    ]

    for (const route of routes) {
      expect((await w.app.request(route.path, { method: route.method })).status, `${route.method} ${route.path}`).toBe(401)
    }
  })

  it('add with If-Match, answer 201 with the new revision as the ETag, and show the reference to a viewer and on the record list', async () => {
    const w = await world('xref-route-add', { records })

    const added = await addCompany(w)
    const text = await added.text()

    expect(added.status, text).toBe(201)
    expect(added.headers.get('etag')).toBe('"2"')
    expect(text).not.toContain(KEY)
    const { ref, revision } = changedSchema.parse(JSON.parse(text))
    expect(revision).toBe(2)
    expect(ref).toMatchObject({ objectType: 'company', displayName: 'Acme Hosting', status: null, url: `${ADDRESS}/companies/${COMPANY}`, goneAt: null })

    const listed = await w.app.request(refsPath(w.workspace.slug, w.noteId), as(w.viewer))
    expect(listed.status).toBe(200)
    expect(listed.headers.get('cache-control')).toBe('no-store')
    const body = listSchema.parse(await listed.json())
    expect(body.refs.map((entry) => entry.id)).toEqual([ref.id])
    expect(body.declared.map((entry) => entry.label)).toEqual(['Kelpie company', 'Kelpie deal'])

    const list = await w.app.request(`/v1/workspaces/${w.workspace.slug}/records?type=test_note`, as(w.viewer))
    const rows = z.object({ records: z.array(z.object({ id: z.string(), externalRefs: z.array(z.unknown()).optional() })) }).parse(await list.json())
    expect(rows.records.find((row) => row.id === w.noteId)?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'company', displayName: 'Acme Hosting', gone: false }])
  })

  it('show the references on the single-record GET to a viewer, as the record list does', async () => {
    const w = await world('xref-route-get', { records })
    expect((await addCompany(w)).status).toBe(201)

    const response = await w.app.request(`/v1/workspaces/${w.workspace.slug}/records/${w.noteId}`, as(w.viewer))
    expect(response.status).toBe(200)
    const body = z.object({ record: z.object({ externalRefs: z.array(refSchema) }).passthrough() }).parse(await response.json())
    expect(body.record.externalRefs).toMatchObject([{ objectType: 'company', displayName: 'Acme Hosting', goneAt: null }])
  })

  it('need If-Match to add or remove, and answer a stale one with 409 and the record as it is now', async () => {
    const w = await world('xref-route-stale', { records })

    const missing = await w.app.request(refsPath(w.workspace.slug, w.noteId), as(w.editor, { method: 'POST', body: { provider: 'kelpie', address: COMPANY, objectType: 'company' } }))
    expect(missing.status).toBe(428)

    expect((await addCompany(w)).status).toBe(201)
    const stale = await addCompany(w, 1)
    expect(stale.status).toBe(409)
    expect(stale.headers.get('etag')).toBe('"2"')
    expect(await stale.json()).toMatchObject({ error: 'stale_revision', record: { id: w.noteId, revision: 2 } })
  })

  it('remove with 200 and the new revision, and refresh with no new revision', async () => {
    const w = await world('xref-route-remove', { records })
    const { ref } = changedSchema.parse(await (await addCompany(w)).json())

    const refreshed = await w.app.request(refsPath(w.workspace.slug, w.noteId, `/${ref.id}/refresh`), as(w.editor, { method: 'POST' }))
    expect(refreshed.status).toBe(200)
    expect(refreshedSchema.parse(await refreshed.json()).result).toBe('refreshed')

    const removed = await w.app.request(refsPath(w.workspace.slug, w.noteId, `/${ref.id}`), as(w.editor, { method: 'DELETE', headers: { 'if-match': '"2"' } }))
    expect(removed.status).toBe(200)
    expect(removed.headers.get('etag')).toBe('"3"')
    expect(listSchema.parse(await (await w.app.request(refsPath(w.workspace.slug, w.noteId), as(w.editor))).json()).refs).toEqual([])
  })

  it('answer 424 with the reason when Kelpie cannot answer, and never with the key', async () => {
    const w = await world('xref-route-down', { recordStatus: 503 })

    const response = await addCompany(w)
    const text = await response.text()

    expect(response.status).toBe(424)
    expect(JSON.parse(text)).toMatchObject({ error: 'external_unavailable', reason: 'kelpie_error' })
    expect(text).not.toContain(KEY)
  })

  it('answer 422 for an item Kelpie does not have, 403 to a viewer, and 404 to someone outside the workspace', async () => {
    const w = await world('xref-route-reach', { records: {} })

    expect((await addCompany(w)).status).toBe(422)
    const viewerAdd = await w.app.request(
      refsPath(w.workspace.slug, w.noteId),
      as(w.viewer, { method: 'POST', body: { provider: 'kelpie', address: COMPANY, objectType: 'company' }, headers: { 'if-match': '"1"' } }),
    )
    expect(viewerAdd.status).toBe(403)
    expect((await w.app.request(refsPath(w.workspace.slug, w.noteId), as(w.outsider))).status).toBe(404)
  })

  it('refuse a body with unknown keys', async () => {
    const w = await world('xref-route-body', { records })
    const response = await w.app.request(
      refsPath(w.workspace.slug, w.noteId),
      as(w.editor, { method: 'POST', body: { provider: 'kelpie', address: COMPANY, apiKey: 'x' }, headers: { 'if-match': '"1"' } }),
    )

    expect(response.status).toBe(400)
  })
})

describe('the external reference search route (VEL-558)', () => {
  const searchItems = { company: [{ id: COMPANY, title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' }] }
  const searchSchema = z
    .object({
      items: z.array(z.object({ externalId: z.string(), displayName: z.string(), description: z.string().nullable(), detail: z.string().nullable(), alreadyLinked: z.boolean() }).strict()),
      createUrl: z.string().nullable(),
    })
    .strict()

  function searchPath(w: World, query: Record<string, string>): string {
    return `${refsPath(w.workspace.slug, w.noteId, '/search')}?${new URLSearchParams(query).toString()}`
  }

  const acme = { provider: 'kelpie', objectType: 'company', q: 'acme' }

  it('answers 401 without a session', async () => {
    const w = await world('xsearch-route-signed-out', { records, searchItems })

    expect((await w.app.request(searchPath(w, acme))).status).toBe(401)
  })

  it('answers 200 with the results, uncached, marking an item already linked, and never with the key', async () => {
    const w = await world('xsearch-route-found', { records, searchItems })
    expect((await addCompany(w)).status).toBe(201)

    const response = await w.app.request(searchPath(w, acme), as(w.editor))
    const text = await response.text()

    expect(response.status, text).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(text).not.toContain(KEY)
    expect(searchSchema.parse(JSON.parse(text))).toEqual({
      items: [{ externalId: COMPANY, displayName: 'Acme Hosting', description: 'acme.example', detail: 'Our hosting provider', alreadyLinked: true }],
      createUrl: `${ADDRESS}/companies`,
    })
  })

  it('is not taken for a reference id by the routes under it', async () => {
    const w = await world('xsearch-route-path', { records, searchItems })

    expect((await w.app.request(refsPath(w.workspace.slug, w.noteId, '/search'), as(w.editor, { method: 'DELETE', headers: { 'if-match': '"1"' } }))).status).toBe(404)
    expect((await w.app.request(searchPath(w, acme), as(w.editor))).status).toBe(200)
  })

  it('answers 400 for a missing parameter, a short query, or one Kelpie would not take', async () => {
    const w = await world('xsearch-route-input', { records, searchItems })

    expect((await w.app.request(searchPath(w, { provider: 'kelpie', objectType: 'company' }), as(w.editor))).status).toBe(400)
    expect(await (await w.app.request(searchPath(w, { ...acme, q: 'a' }), as(w.editor))).json()).toMatchObject({ error: 'invalid_input' })
    expect((await w.app.request(searchPath(w, { ...acme, q: 'a'.repeat(201) }), as(w.editor))).status).toBe(400)
  })

  it('answers 422 for a kind the record’s type does not take, 403 to a viewer and 404 to someone outside the workspace', async () => {
    const w = await world('xsearch-route-reach', { records, searchItems })

    expect(await (await w.app.request(searchPath(w, { ...acme, objectType: 'partnership' }), as(w.editor))).json()).toMatchObject({ error: 'object_type_not_allowed' })
    expect((await w.app.request(searchPath(w, acme), as(w.viewer))).status).toBe(403)
    expect((await w.app.request(searchPath(w, acme), as(w.outsider))).status).toBe(404)
  })

  it('answers 424 with the reason and a message when Kelpie cannot answer', async () => {
    const w = await world('xsearch-route-down', { records, searchStatus: 429 })

    const response = await w.app.request(searchPath(w, acme), as(w.editor))
    const text = await response.text()

    expect(response.status).toBe(424)
    expect(JSON.parse(text)).toMatchObject({ error: 'external_unavailable', reason: 'rate_limited', message: expect.any(String) })
    expect(text).not.toContain(KEY)
  })

  it('takes an API key, acting for its person', async () => {
    const w = await world('xsearch-route-key', { records, searchItems })
    const owner = await recordCaller(database.db, 'xsearch-route-key-owner')
    await addMembership(database.db, w.workspace.id, owner.actor.account.id, 'editor')
    const created = await testApiKeyService(database.db).createMine(owner, { name: 'Picker', role: 'editor' })

    if (created.kind !== 'ok') {
      throw new Error('The key was not created')
    }

    const response = await w.app.request(searchPath(w, acme), { headers: { authorization: `Bearer ${created.value.secret}` } })

    expect(response.status, await response.clone().text()).toBe(200)
    expect(searchSchema.parse(await response.json()).items).toHaveLength(1)
  })
})

describe('the external reference contacts route (VEL-559)', () => {
  const PERSON = 'per_01J8ZQ3R9V6Y'
  const DEAL = 'del_01J8ZQ3R9V6Y'
  const people = { people: [{ id: PERSON, name: 'Dana Smith', email: 'dana@acme.example' }], positions: [{ person_id: PERSON, title: 'CTO' }] }
  const contactsSchema = z
    .object({
      contacts: z.array(z.object({ externalId: z.string(), name: z.string(), email: z.string().nullable(), titles: z.array(z.string()), url: z.string() }).strict()),
      truncated: z.boolean(),
    })
    .strict()

  function contactsPath(w: World, refId: string): string {
    return refsPath(w.workspace.slug, w.noteId, `/${refId}/contacts`)
  }

  async function addedRefId(w: World, address = `${ADDRESS}/companies/${COMPANY}`): Promise<string> {
    const response = await w.app.request(
      refsPath(w.workspace.slug, w.noteId),
      as(w.editor, { method: 'POST', body: { provider: 'kelpie', address }, headers: { 'if-match': '"1"' } }),
    )
    expect(response.status).toBe(201)

    return changedSchema.parse(await response.json()).ref.id
  }

  it('answer 200 with the people at the company, to a viewer, uncached, and never with the key', async () => {
    const w = await world('xcon-route-found', { records, ...people })
    const refId = await addedRefId(w)

    const response = await w.app.request(contactsPath(w, refId), as(w.viewer))
    const text = await response.text()

    expect(response.status, text).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(text).not.toContain(KEY)
    expect(contactsSchema.parse(JSON.parse(text))).toEqual({
      contacts: [{ externalId: PERSON, name: 'Dana Smith', email: 'dana@acme.example', titles: ['CTO'], url: `${ADDRESS}/people/${PERSON}` }],
      truncated: false,
    })
  })

  it('answer 404 for a reference the record does not hold or an id that is not one, and 404 to someone outside the workspace', async () => {
    const w = await world('xcon-route-missing', { records, ...people })
    const refId = await addedRefId(w)

    expect((await w.app.request(contactsPath(w, randomUUID()), as(w.viewer))).status).toBe(404)
    expect((await w.app.request(contactsPath(w, encodeURIComponent('ref\u0000x')), as(w.viewer))).status).toBe(404)
    expect((await w.app.request(contactsPath(w, refId), as(w.outsider))).status).toBe(404)
  })

  it('answer 422 for a deal, which has no contacts', async () => {
    const w = await world('xcon-route-deal', { records: { ...records, [`deals/${DEAL}`]: { id: DEAL, name: 'Acme renewal' } }, ...people })
    const refId = await addedRefId(w, `${ADDRESS}/deals/${DEAL}`)

    const response = await w.app.request(contactsPath(w, refId), as(w.editor))

    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: 'contacts_not_supported' })
  })

  it('answer 424 with the reason and a message when Kelpie cannot list the people, and never with the key', async () => {
    const w = await world('xcon-route-down', { records, contactsStatus: 429 })
    const refId = await addedRefId(w)

    const response = await w.app.request(contactsPath(w, refId), as(w.editor))
    const text = await response.text()

    expect(response.status).toBe(424)
    expect(JSON.parse(text)).toMatchObject({ error: 'external_unavailable', reason: 'rate_limited', message: expect.any(String) })
    expect(text).not.toContain(KEY)
  })
})
