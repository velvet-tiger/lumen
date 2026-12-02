import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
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

const tagSchema = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    name: z.string(),
    archived: z.boolean(),
    records: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict()
const oneTagSchema = z.object({ tag: tagSchema })
const tagListSchema = z.object({ tags: z.array(tagSchema) })
const recordSchema = z.object({
  record: z.object({ id: z.string(), revision: z.number(), tags: z.array(z.object({ id: z.string(), name: z.string(), archived: z.boolean() }).strict()) }),
})
const pageSchema = z.object({ records: z.array(z.object({ id: z.string() })) })

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  readonly outsider: SignedInPerson
  readonly personId: string
}

function tagsPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/tags${suffix}`
}

function recordsPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records${suffix}`
}

async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes)
  // One at a time: each sign-in stubs Google's token endpoint with its own claims.
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  const workspace = await createTestWorkspace(database.db, label)
  const directory = await ensureDirectoryWorkspace(database.db)
  await addMembership(database.db, workspace.id, editor.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')

  const person = await app.request(
    recordsPath(directory.slug),
    as(directoryOwner, {
      method: 'POST',
      body: { type: 'person', title: `Owner ${label}`, slug: `owner-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Engineer' } },
    }),
  )
  expect(person.status, await person.clone().text()).toBe(201)

  return { app, workspace, editor, viewer, outsider, personId: recordSchema.parse(await person.json()).record.id }
}

async function createTag(w: World, name: string): Promise<z.infer<typeof tagSchema>> {
  const response = await w.app.request(tagsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: { name } }))

  expect(response.status, await response.clone().text()).toBe(201)
  return oneTagSchema.parse(await response.json()).tag
}

function note(w: World, overrides: Record<string, unknown> = {}) {
  return { type: 'test_note', title: 'Note', status: 'draft', ownerId: w.personId, body: '', fields: { topic: 'backups' }, classification: 'internal', ...overrides }
}

describe('tag routes', () => {
  it('answer 401 without a session', async () => {
    const w = await world('tag-signed-out')

    for (const [method, path] of [
      ['GET', tagsPath(w.workspace.slug)],
      ['POST', tagsPath(w.workspace.slug)],
      ['PATCH', tagsPath(w.workspace.slug, '/x')],
      ['POST', tagsPath(w.workspace.slug, '/x/archive')],
      ['DELETE', tagsPath(w.workspace.slug, '/x')],
    ] as const) {
      const response = await w.app.request(path, { method })

      expect(response.status, `${method} ${path}`).toBe(401)
    }
  })

  it('create, list, rename, archive, restore and delete a tag, with no caching', async () => {
    const w = await world('tag-life')
    const hq = await createTag(w, 'HQ')

    expect(hq).toMatchObject({ name: 'HQ', archived: false, records: 0, workspaceId: w.workspace.id })

    const listed = await w.app.request(tagsPath(w.workspace.slug), as(w.viewer))
    expect(listed.status).toBe(200)
    expect(listed.headers.get('cache-control')).toBe('no-store')
    expect(tagListSchema.parse(await listed.json()).tags.map((entry) => entry.name)).toEqual(['HQ'])

    const renamed = await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}`), as(w.editor, { method: 'PATCH', body: { name: 'People' } }))
    expect(renamed.status).toBe(200)
    expect(oneTagSchema.parse(await renamed.json()).tag.name).toBe('People')

    const archived = await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}/archive`), as(w.editor, { method: 'POST' }))
    expect(oneTagSchema.parse(await archived.json()).tag.archived).toBe(true)
    expect(tagListSchema.parse(await (await w.app.request(tagsPath(w.workspace.slug), as(w.viewer))).json()).tags).toEqual([])
    const withArchived = await w.app.request(tagsPath(w.workspace.slug, '?archived=true'), as(w.viewer))
    expect(tagListSchema.parse(await withArchived.json()).tags.map((entry) => entry.id)).toEqual([hq.id])

    const restored = await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}/restore`), as(w.editor, { method: 'POST' }))
    expect(oneTagSchema.parse(await restored.json()).tag.archived).toBe(false)

    const deleted = await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}`), as(w.editor, { method: 'DELETE' }))
    expect(deleted.status).toBe(204)
  })

  it('answer 403 to a viewer, 404 to an outsider, 409 for a taken name, and 400 for a malformed body or query', async () => {
    const w = await world('tag-refusals')
    const hq = await createTag(w, 'HQ')

    const viewerCreate = await w.app.request(tagsPath(w.workspace.slug), as(w.viewer, { method: 'POST', body: { name: 'Inventory' } }))
    expect(viewerCreate.status).toBe(403)
    expect(await viewerCreate.json()).toEqual({ error: 'forbidden' })

    expect((await w.app.request(tagsPath(w.workspace.slug), as(w.outsider))).status).toBe(404)
    expect((await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}`), as(w.outsider, { method: 'DELETE' }))).status).toBe(404)

    const taken = await w.app.request(tagsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: { name: 'hq' } }))
    expect(taken.status).toBe(409)
    expect(await taken.json()).toEqual({ error: 'tag_name_taken' })

    const blank = await w.app.request(tagsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: { name: ' ' } }))
    expect(blank.status).toBe(400)
    expect(await blank.json()).toMatchObject({ error: 'invalid_input', issues: [{ path: 'name' }] })

    expect((await w.app.request(tagsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: { title: 'Inventory' } }))).status).toBe(400)
    expect((await w.app.request(tagsPath(w.workspace.slug, '?archived=maybe'), as(w.viewer))).status).toBe(400)
    expect((await w.app.request(tagsPath(w.workspace.slug, '?archived=true&archived=false'), as(w.viewer))).status).toBe(400)
  })

  it('refuse a change from another origin made with the session cookie', async () => {
    const w = await world('tag-origin')
    const init = as(w.editor, { method: 'POST', body: { name: 'Inventory' } })
    const response = await w.app.request(tagsPath(w.workspace.slug), { ...init, headers: { ...init.headers, origin: 'https://elsewhere.example' } })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })

  it('answer 409 tag_in_use for a tag on a record, and the record routes set, show and filter by tags', async () => {
    const w = await world('tag-records')
    const hq = await createTag(w, 'HQ')
    const inventory = await createTag(w, 'Inventory')

    const created = await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: note(w, { tagIds: [hq.id] }) }))
    expect(created.status, await created.clone().text()).toBe(201)
    const record = recordSchema.parse(await created.json()).record
    expect(record.tags).toEqual([{ id: hq.id, name: 'HQ', archived: false }])

    const inUse = await w.app.request(tagsPath(w.workspace.slug, `/${hq.id}`), as(w.editor, { method: 'DELETE' }))
    expect(inUse.status).toBe(409)
    expect(await inUse.json()).toEqual({ error: 'tag_in_use' })

    const changed = await w.app.request(
      recordsPath(w.workspace.slug, `/${record.id}`),
      as(w.editor, { method: 'PATCH', body: { tagIds: [inventory.id] }, headers: { 'if-match': `"${record.revision}"` } }),
    )
    expect(changed.status, await changed.clone().text()).toBe(200)
    expect(recordSchema.parse(await changed.json()).record.tags.map((entry) => entry.name)).toEqual(['Inventory'])

    const filtered = await w.app.request(recordsPath(w.workspace.slug, `?tag=${encodeURIComponent(inventory.id)}`), as(w.viewer))
    expect(pageSchema.parse(await filtered.json()).records.map((entry) => entry.id)).toEqual([record.id])
    expect((await w.app.request(recordsPath(w.workspace.slug, `?tag=a&tag=b`), as(w.viewer))).status).toBe(400)

    const unknown = await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: note(w, { title: 'Other', tagIds: ['no-such-tag'] }) }))
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({ error: 'tag_invalid' })

    const notList = await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: note(w, { title: 'Other', tagIds: 'HQ' }) }))
    expect(notList.status).toBe(400)
    expect(await notList.json()).toEqual({ error: 'invalid_request' })
  })
})
