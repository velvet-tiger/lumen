import { randomUUID } from 'node:crypto'

import { asc, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { recordRevision } from '../db/schema/index.ts'
import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

/**
 * The history routes (VEL-527, ADR-0013): listing a record's revisions, reading
 * one, reverting, and the provenance every write route takes.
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

const recordSchema = z.object({ id: z.string(), revision: z.number(), title: z.string(), body: z.string() })
const oneSchema = z.object({ record: recordSchema })

const summarySchema = z
  .object({
    revision: z.number(),
    createdAt: z.iso.datetime(),
    actor: z
      .object({
        kind: z.string(),
        accountId: z.string().nullable(),
        name: z.string().nullable(),
        credential: z.object({ name: z.string().nullable(), deleted: z.boolean() }).strict().nullable(),
      })
      .strict(),
    surface: z.string(),
    summary: z.string().nullable(),
    sources: z.array(z.string()),
    revertedFrom: z.number().nullable(),
    title: z.string(),
    status: z.string(),
    archived: z.boolean(),
    redactedAt: z.iso.datetime().nullable(),
  })
  .strict()

const pageSchema = z.object({ revisions: z.array(summarySchema), nextCursor: z.string().nullable(), hiddenCount: z.number() }).strict()

const fullSchema = z.object({
  revision: summarySchema
    .extend({
      slug: z.string(),
      owner: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
      body: z.string(),
      fields: z.record(z.string(), z.unknown()),
      classification: z.string().nullable(),
      reviewBy: z.string().nullable(),
      tags: z.array(z.object({ id: z.string(), name: z.string() })),
      externalRefs: z.array(z.object({ provider: z.string(), objectType: z.string(), externalId: z.string(), displayName: z.string() }).strict()),
    })
    .strict(),
})

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  readonly outsider: SignedInPerson
  readonly noteId: string
}

function recordsPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records${suffix}`
}

function ifMatch(revision: number) {
  return { 'if-match': `"${revision}"` }
}

async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const workspace = await createTestWorkspace(database.db, `${label}-a`)
  const other = await createTestWorkspace(database.db, `${label}-b`)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, editor.accountId, 'editor')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, other.id, outsider.accountId, 'owner')

  const directory = await ensureDirectoryWorkspace(database.db)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')
  const person = await app.request(
    recordsPath(directory.slug),
    as(directoryOwner, { method: 'POST', body: { type: 'person', title: `Alex ${label}`, slug: `alex-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Engineer' } } }),
  )
  const personId = oneSchema.parse(await person.json()).record.id
  const note = await app.request(
    recordsPath(workspace.slug),
    as(editor, {
      method: 'POST',
      body: {
        type: 'test_note',
        title: 'Backup policy',
        status: 'draft',
        ownerId: personId,
        body: 'v1',
        fields: { topic: 'backups' },
        classification: 'internal',
        summary: 'First version',
        sources: ['https://example.com/backups'],
      },
    }),
  )
  expect(note.status, await note.clone().text()).toBe(201)

  return { app, workspace, editor, viewer, outsider, noteId: oneSchema.parse(await note.json()).record.id }
}

async function storedRevisions(recordId: string) {
  return database.db.select().from(recordRevision).where(eq(recordRevision.recordId, recordId)).orderBy(asc(recordRevision.revision))
}

describe('provenance on the write routes', () => {
  it('keeps the summary and sources of a create, a change, and an archive and restore with or without a body', async () => {
    const w = await world('rev-route-provenance')
    const path = (suffix = '') => recordsPath(w.workspace.slug, `/${w.noteId}${suffix}`)

    const patched = await w.app.request(path(), as(w.editor, { method: 'PATCH', body: { body: 'v2', summary: 'Second', sources: ['VEL-527'] }, headers: ifMatch(1) }))
    expect(patched.status, await patched.clone().text()).toBe(200)

    expect((await w.app.request(path('/archive'), as(w.editor, { method: 'POST', headers: ifMatch(2) }))).status).toBe(200)
    expect((await w.app.request(path('/restore'), as(w.editor, { method: 'POST', body: { summary: 'Back in use' }, headers: ifMatch(3) }))).status).toBe(200)
    expect((await w.app.request(path('/archive'), as(w.editor, { method: 'POST', body: { colour: 'red' }, headers: ifMatch(4) }))).status).toBe(400)

    const rows = await storedRevisions(w.noteId)
    expect(rows.map((row) => [row.revision, row.surface, row.summary, row.sources])).toEqual([
      [1, 'ui', 'First version', ['https://example.com/backups']],
      [2, 'ui', 'Second', ['VEL-527']],
      [3, 'ui', null, []],
      [4, 'ui', 'Back in use', []],
    ])
  })
})

describe('GET .../records/:id/revisions', () => {
  it('lists revisions newest first in pages, and reads one in full', async () => {
    const w = await world('rev-route-list')
    const path = (suffix = '') => recordsPath(w.workspace.slug, `/${w.noteId}${suffix}`)
    expect((await w.app.request(path(), as(w.editor, { method: 'PATCH', body: { body: 'v2' }, headers: ifMatch(1) }))).status).toBe(200)

    const first = await w.app.request(path('/revisions?limit=1'), as(w.viewer))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('no-store')
    const page = pageSchema.parse(await first.json())
    expect(page.revisions.map((revision) => revision.revision)).toEqual([2])
    expect(page.revisions[0]?.actor).toMatchObject({ kind: 'account', accountId: w.editor.accountId })
    expect(page.hiddenCount).toBe(0)

    const next = pageSchema.parse(await (await w.app.request(path(`/revisions?cursor=${page.nextCursor ?? ''}`), as(w.viewer))).json())
    expect(next).toMatchObject({ nextCursor: null, revisions: [{ revision: 1, summary: 'First version', sources: ['https://example.com/backups'] }] })

    const one = fullSchema.parse(await (await w.app.request(path('/revisions/1'), as(w.viewer))).json())
    expect(one.revision).toMatchObject({ revision: 1, body: 'v1', fields: { topic: 'backups' }, tags: [], externalRefs: [] })
  })

  it('answers 400 to a bad query, and 404 to a bad or unknown revision and to someone outside the workspace', async () => {
    const w = await world('rev-route-refusals')
    const path = (suffix: string) => recordsPath(w.workspace.slug, `/${w.noteId}${suffix}`)

    for (const query of ['?limit=0', '?limit=abc', '?cursor=x', '?cursor=9999999999', '?limit=1&limit=2', '?colour=red']) {
      expect((await w.app.request(path(`/revisions${query}`), as(w.viewer))).status, query).toBe(400)
    }

    // Past the largest revision Postgres stores is a missing revision, not a failed query.
    for (const suffix of ['/revisions/0', '/revisions/abc', '/revisions/9', '/revisions/9999999999']) {
      expect((await w.app.request(path(suffix), as(w.viewer))).status, suffix).toBe(404)
    }

    expect((await w.app.request(path('/revisions'), as(w.outsider))).status).toBe(404)
  })
})

describe('POST .../records/:id/revert', () => {
  it('reverts with If-Match, answering with the record and its new revision as the ETag', async () => {
    const w = await world('rev-route-revert')
    const path = (suffix = '') => recordsPath(w.workspace.slug, `/${w.noteId}${suffix}`)
    expect((await w.app.request(path(), as(w.editor, { method: 'PATCH', body: { body: 'v2' }, headers: ifMatch(1) }))).status).toBe(200)

    const response = await w.app.request(path('/revert'), as(w.editor, { method: 'POST', body: { toRevision: 1, summary: 'Undo' }, headers: ifMatch(2) }))

    expect(response.status, await response.clone().text()).toBe(200)
    expect(response.headers.get('etag')).toBe('"3"')
    expect(oneSchema.parse(await response.json()).record).toMatchObject({ revision: 3, body: 'v1' })
    expect((await storedRevisions(w.noteId)).at(-1)).toMatchObject({ revertedFrom: 1, summary: 'Undo', surface: 'ui' })
  })

  it('answers 428 without If-Match, 400 for a bad one or body, 409 stale or for the current revision, and 403 to a viewer', async () => {
    const w = await world('rev-route-revert-refusals')
    const path = recordsPath(w.workspace.slug, `/${w.noteId}/revert`)
    const revert = (person: SignedInPerson, body: unknown, headers: Record<string, string>) => w.app.request(path, as(person, { method: 'POST', body, headers }))

    expect((await revert(w.editor, { toRevision: 1 }, {})).status).toBe(428)
    expect((await revert(w.editor, { toRevision: 1 }, { 'if-match': 'one' })).status).toBe(400)
    expect((await revert(w.editor, { toRevision: '1' }, ifMatch(1))).status).toBe(400)
    expect((await revert(w.editor, { toRevision: 9_999_999_999 }, ifMatch(1))).status).toBe(400)

    const stale = await revert(w.editor, { toRevision: 1 }, ifMatch(5))
    expect(stale.status).toBe(409)
    expect(z.object({ error: z.literal('stale'), record: recordSchema }).parse(await stale.json()).record.revision).toBe(1)

    const current = await revert(w.editor, { toRevision: 1 }, ifMatch(1))
    expect(current.status).toBe(409)
    expect(await current.json()).toMatchObject({ error: 'no_change' })

    expect((await revert(w.viewer, { toRevision: 1 }, ifMatch(1))).status).toBe(403)
    expect((await storedRevisions(w.noteId)).length).toBe(1)
  })
})
