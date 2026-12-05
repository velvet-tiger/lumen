import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fakeKelpie } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { testRecordTypes } from '../testing/records.ts'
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
    url: z.string(),
    goneAt: z.string().nullable(),
    refreshedAt: z.string(),
    createdAt: z.string(),
  })
  .strict()
const listSchema = z
  .object({
    refs: z.array(refSchema),
    declared: z.array(z.object({ provider: z.string(), providerDisplayName: z.string(), objectType: z.string(), objectTypeDisplayName: z.string(), label: z.string() }).strict()),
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
    expect(ref).toMatchObject({ objectType: 'company', displayName: 'Acme Hosting', url: `${ADDRESS}/companies/${COMPANY}`, goneAt: null })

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
