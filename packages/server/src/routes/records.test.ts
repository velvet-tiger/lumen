import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { record } from '../db/schema/index.ts'
import { RECORD_BODY_MAX_CHARACTERS } from '../records/recordRules.ts'
import { createTestApp, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { encodeRecordCursor } from '../services/records.ts'
import { listInputFromQuery } from './records.ts'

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

const recordSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  type: z.string(),
  title: z.string(),
  slug: z.string(),
  status: z.string(),
  ownerId: z.string().nullable(),
  body: z.string(),
  fields: z.record(z.string(), z.unknown()),
  classification: z.string().nullable(),
  reviewBy: z.string().nullable(),
  revision: z.number(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})

type RecordJson = z.infer<typeof recordSchema>

const oneSchema = z.object({ record: recordSchema })
const pageSchema = z.object({ records: z.array(recordSchema), nextCursor: z.string().nullable() })

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly other: TestWorkspace
  readonly owner: SignedInPerson
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  /** Owner of `other`, and in no role in `workspace`. */
  readonly outsider: SignedInPerson
  /** A Person in `workspace`, to own notes. */
  readonly person: RecordJson
  /** A note in `workspace`, at revision 1. */
  readonly note: RecordJson
}

async function created(response: Response): Promise<RecordJson> {
  expect(response.status, await response.clone().text()).toBe(201)
  return oneSchema.parse(await response.json()).record
}

function recordsPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records${suffix}`
}

function noteBody(ownerId: string, overrides: Record<string, unknown> = {}) {
  return {
    type: 'test_note',
    title: 'Backup policy',
    status: 'draft',
    ownerId,
    body: '# Backups\n\nNightly.',
    fields: { topic: 'backups' },
    classification: 'internal',
    ...overrides,
  }
}

/** Two workspaces: one with an owner, editor and viewer, a Person and a note, and one the outsider owns. */
async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes)
  // One at a time: each sign-in stubs Google's token endpoint with its own claims.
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

  // An owner must be a Person in the record's own workspace (ADR-0031).
  const person = await created(
    await app.request(
      recordsPath(workspace.slug),
      as(owner, { method: 'POST', body: { type: 'person', title: `Alex ${label}`, slug: `alex-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Engineer' } } }),
    ),
  )
  const note = await created(await app.request(recordsPath(workspace.slug), as(editor, { method: 'POST', body: noteBody(person.id) })))

  return { app, workspace, other, owner, editor, viewer, outsider, person, note }
}

async function storedRevision(id: string): Promise<number | undefined> {
  const [row] = await database.db.select({ revision: record.revision }).from(record).where(eq(record.id, id))
  return row?.revision
}

function ifMatch(revision: number) {
  return { 'if-match': `"${revision}"` }
}

/** Every record route in `slug`, naming `recordId`, as one person's requests. */
function everyRecordRoute(slug: string, recordId: string, ownerId: string) {
  return [
    { path: recordsPath(slug), method: 'GET' },
    { path: recordsPath(slug), method: 'POST', body: noteBody(ownerId, { slug: 'route-check' }) },
    { path: recordsPath(slug, `/${recordId}`), method: 'GET' },
    { path: recordsPath(slug, `/${recordId}`), method: 'PATCH', body: { body: 'changed' }, headers: ifMatch(1) },
    { path: recordsPath(slug, `/${recordId}/archive`), method: 'POST', headers: ifMatch(1) },
    { path: recordsPath(slug, `/${recordId}/restore`), method: 'POST', headers: ifMatch(1) },
    { path: recordsPath(slug, `/${recordId}/revisions`), method: 'GET' },
    { path: recordsPath(slug, `/${recordId}/revisions/1`), method: 'GET' },
    { path: recordsPath(slug, `/${recordId}/revert`), method: 'POST', body: { toRevision: 1 }, headers: ifMatch(1) },
  ] as const
}

describe('record routes without a session', () => {
  it('answer 401', async () => {
    const w = await world('rec-signed-out')
    const routes = [
      ...everyRecordRoute(w.workspace.slug, w.note.id, w.person.id),
      { path: '/v1/record-types', method: 'GET' },
      { path: '/v1/record-types/test_note', method: 'GET' },
      { path: `/v1/workspaces/${w.workspace.slug}/owner-candidates`, method: 'GET' },
    ]

    for (const route of routes) {
      const response = await w.app.request(route.path, { method: route.method })

      expect(response.status, `${route.method} ${route.path}`).toBe(401)
      expect(await response.json()).toEqual({ error: 'unauthenticated' })
    }
  })
})

describe('record types', () => {
  it('lists every type and describes one with the JSON Schema of its fields and the classification scale', async () => {
    const w = await world('rec-types')

    const listed = await w.app.request('/v1/record-types', as(w.viewer))
    expect(listed.status).toBe(200)
    expect(listed.headers.get('cache-control')).toBe('no-store')
    expect(z.object({ types: z.array(z.object({ name: z.string() })) }).parse(await listed.json()).types.map((type) => type.name)).toEqual([
      'test_note',
      'person',
      'test_event',
    ])

    const described = await w.app.request('/v1/record-types/test_note', as(w.viewer))
    expect(described.status).toBe(200)
    expect(await described.json()).toMatchObject({
      type: {
        name: 'test_note',
        statuses: ['draft', 'published'],
        hasClassification: true,
        ownerRequired: true,
        fieldsSchema: { type: 'object', required: ['topic'] },
      },
      classifications: ['none', 'internal', 'personal_information', 'health_information'],
    })

    // Every type carries a layout, its own or the default (VEL-649), in the list and the description.
    const layouts = z.object({ types: z.array(z.object({ name: z.string(), layout: z.object({ sections: z.array(z.unknown()).min(1) }) })) })
    expect(layouts.parse(await (await w.app.request('/v1/record-types', as(w.viewer))).json()).types).toHaveLength(3)
    expect(await (await w.app.request('/v1/record-types/person', as(w.viewer))).json()).toMatchObject({
      type: { layout: { sections: [{ columns: [['status', 'owner', 'tags', 'reviewBy', 'field:role', 'updated', 'body', 'ownedRecords', 'links', 'attachments', 'history']] }] } },
    })

    const dated = await w.app.request('/v1/record-types/test_event', as(w.viewer))
    expect(await dated.json()).toMatchObject({
      type: { sortableDateFields: ['startsOn', 'endsOn'], defaultSort: 'field:startsOn', listColumns: ['startsOn', 'host'], hiddenStatuses: ['held'] },
    })

    for (const name of ['no_such_type', 'Bad-Name']) {
      const missing = await w.app.request(`/v1/record-types/${name}`, as(w.viewer))
      expect(missing.status, name).toBe(404)
      expect(await missing.json()).toEqual({ error: 'not_found' })
    }
  })
})

describe('creating and reading records', () => {
  it('creates a record, gives its revision as the ETag, and lets any member read it', async () => {
    const w = await world('rec-read')

    expect(w.note).toMatchObject({ type: 'test_note', slug: 'backup-policy', revision: 1, ownerId: w.person.id, archivedAt: null })

    for (const person of [w.owner, w.editor, w.viewer]) {
      const one = await w.app.request(recordsPath(w.workspace.slug, `/${w.note.id}`), as(person))
      expect(one.status).toBe(200)
      expect(one.headers.get('etag')).toBe('"1"')
      expect(one.headers.get('cache-control')).toBe('no-store')
      expect(oneSchema.parse(await one.json()).record).toEqual(w.note)
    }

    const page = await w.app.request(recordsPath(w.workspace.slug), as(w.viewer))
    // The Person lives in this workspace too, made before the note.
    expect(pageSchema.parse(await page.json()).records.map((row) => row.id)).toEqual([w.note.id, w.person.id])
  })

  it('answers each refusal with its status, and names the fields at fault', async () => {
    const w = await world('rec-refuse')
    const post = (body: unknown) => w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body }))

    const badFields = await post(noteBody(w.person.id, { fields: { pages: 3 } }))
    expect(badFields.status).toBe(422)
    expect(await badFields.json()).toEqual({ error: 'invalid_fields', issues: [expect.objectContaining({ path: 'fields.topic' })] })

    const expectations: readonly (readonly [unknown, number, string])[] = [
      [noteBody(w.person.id, { type: 'no_such_type' }), 422, 'unknown_type'],
      [noteBody(w.person.id, { status: 'final' }), 422, 'invalid_status'],
      [noteBody(w.person.id, { classification: 'secret' }), 400, 'invalid_classification'],
      [noteBody(w.person.id, { classification: null }), 422, 'classification_required'],
      [noteBody(w.person.id, { ownerId: w.note.id }), 422, 'invalid_owner'],
      [noteBody(w.person.id, { title: ' ' }), 400, 'invalid_title'],
      [noteBody(w.person.id, { reviewBy: '2026-02-30' }), 400, 'invalid_review_by'],
      [noteBody(w.person.id), 409, 'slug_taken'],
      [noteBody(w.person.id, { slug: 'big', body: 'a'.repeat(RECORD_BODY_MAX_CHARACTERS + 1) }), 413, 'too_large'],
      // Not the shape of a record: an unknown key, and a title that is not text.
      [{ ...noteBody(w.person.id), colour: 'red' }, 400, 'invalid_request'],
      [noteBody(w.person.id, { title: 3 }), 400, 'invalid_request'],
    ]

    for (const [body, status, error] of expectations) {
      const response = await post(body)

      expect(response.status, error).toBe(status)
      expect(await response.json(), error).toMatchObject({ error })
    }

    const notJson = await w.app.request(recordsPath(w.workspace.slug), {
      ...as(w.editor, { method: 'POST' }),
      headers: { ...as(w.editor).headers, 'content-type': 'application/json' },
      body: '{',
    })
    expect(notJson.status).toBe(400)
  })

  it('refuses a change made with the session cookie from another origin', async () => {
    const w = await world('rec-origin')
    const init = as(w.editor, { method: 'POST', body: noteBody(w.person.id, { slug: 'other-origin' }) })

    const response = await w.app.request(recordsPath(w.workspace.slug), { ...init, headers: { ...init.headers, origin: 'https://evil.example' } })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })
})

describe('updating with If-Match', () => {
  it('applies a change at the named revision and gives the new one', async () => {
    const w = await world('rec-update')

    const response = await w.app.request(
      recordsPath(w.workspace.slug, `/${w.note.id}`),
      as(w.editor, { method: 'PATCH', body: { body: 'Hourly.', fields: { topic: 'backups', pages: 2 } }, headers: ifMatch(1) }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('etag')).toBe('"2"')
    expect(oneSchema.parse(await response.json()).record).toMatchObject({ revision: 2, body: 'Hourly.', fields: { topic: 'backups', pages: 2 }, title: 'Backup policy' })
  })

  it('refuses a change without If-Match with 428, and a malformed one with 400, changing nothing', async () => {
    const w = await world('rec-if-match')
    const path = recordsPath(w.workspace.slug, `/${w.note.id}`)

    const missing = await w.app.request(path, as(w.editor, { method: 'PATCH', body: { body: 'x' } }))
    expect(missing.status).toBe(428)
    expect(await missing.json()).toEqual({ error: 'if_match_required' })

    for (const header of ['1', 'W/"1"', '*', '"0"', '"abc"']) {
      const malformed = await w.app.request(path, as(w.editor, { method: 'PATCH', body: { body: 'x' }, headers: { 'if-match': header } }))
      expect(malformed.status, header).toBe(400)
      expect(await malformed.json()).toEqual({ error: 'invalid_if_match' })
    }

    for (const action of ['archive', 'restore']) {
      const response = await w.app.request(recordsPath(w.workspace.slug, `/${w.note.id}/${action}`), as(w.editor, { method: 'POST' }))
      expect(response.status, action).toBe(428)
    }

    expect(await storedRevision(w.note.id)).toBe(1)
  })

  it('answers a change on an old revision with 409 and the record as it is now, changing nothing', async () => {
    const w = await world('rec-stale')
    const path = recordsPath(w.workspace.slug, `/${w.note.id}`)
    const first = await w.app.request(path, as(w.owner, { method: 'PATCH', body: { title: 'Backup and restore' }, headers: ifMatch(1) }))
    expect(first.status).toBe(200)

    const second = await w.app.request(path, as(w.editor, { method: 'PATCH', body: { body: 'Overwrite?' }, headers: ifMatch(1) }))

    expect(second.status).toBe(409)
    expect(second.headers.get('etag')).toBe('"2"')
    const body = z.object({ error: z.literal('stale'), record: recordSchema }).parse(await second.json())
    expect(body.record).toMatchObject({ id: w.note.id, revision: 2, title: 'Backup and restore', body: '# Backups\n\nNightly.' })
    expect(await storedRevision(w.note.id)).toBe(2)

    const staleArchive = await w.app.request(`${path}/archive`, as(w.editor, { method: 'POST', headers: ifMatch(1) }))
    expect(staleArchive.status).toBe(409)
    expect(await staleArchive.json()).toMatchObject({ error: 'stale', record: { revision: 2 } })
  })

  it('refuses an empty change and an unknown key', async () => {
    const w = await world('rec-empty-change')
    const path = recordsPath(w.workspace.slug, `/${w.note.id}`)

    const empty = await w.app.request(path, as(w.editor, { method: 'PATCH', body: {}, headers: ifMatch(1) }))
    expect(empty.status).toBe(400)
    expect(await empty.json()).toMatchObject({ error: 'invalid_input' })

    const typeChange = await w.app.request(path, as(w.editor, { method: 'PATCH', body: { type: 'person' }, headers: ifMatch(1) }))
    expect(typeChange.status).toBe(400)
    expect(await typeChange.json()).toEqual({ error: 'invalid_request' })
  })
})

describe('archiving and restoring', () => {
  it('archives, hides the record from the list unless asked, refuses a change, and restores', async () => {
    const w = await world('rec-archive')
    const path = recordsPath(w.workspace.slug, `/${w.note.id}`)

    const archived = await w.app.request(`${path}/archive`, as(w.editor, { method: 'POST', headers: ifMatch(1) }))
    expect(archived.status).toBe(200)
    expect(oneSchema.parse(await archived.json()).record).toMatchObject({ revision: 2, archivedAt: expect.any(String) })

    const listed = async (query: string) =>
      pageSchema.parse(await (await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))).json()).records.map((row) => row.id)
    expect(await listed('?type=test_note')).toEqual([])
    expect(await listed('?type=test_note&archived=true')).toEqual([w.note.id])

    const change = await w.app.request(path, as(w.editor, { method: 'PATCH', body: { body: 'x' }, headers: ifMatch(2) }))
    expect(change.status).toBe(409)
    expect(await change.json()).toEqual({ error: 'archived' })

    const again = await w.app.request(`${path}/archive`, as(w.editor, { method: 'POST', headers: ifMatch(2) }))
    expect(await again.json()).toEqual({ error: 'already_archived' })

    const restored = await w.app.request(`${path}/restore`, as(w.owner, { method: 'POST', headers: ifMatch(2) }))
    expect(restored.status).toBe(200)
    expect(oneSchema.parse(await restored.json()).record).toMatchObject({ revision: 3, archivedAt: null })

    const notArchived = await w.app.request(`${path}/restore`, as(w.owner, { method: 'POST', headers: ifMatch(3) }))
    expect(notArchived.status).toBe(409)
    expect(await notArchived.json()).toEqual({ error: 'not_archived' })
  })
})

describe('roles and workspace isolation', () => {
  it('answers 403 to every write by a viewer, changing nothing', async () => {
    const w = await world('rec-viewer')

    for (const route of everyRecordRoute(w.workspace.slug, w.note.id, w.person.id).filter((candidate) => candidate.method !== 'GET')) {
      const response = await w.app.request(route.path, as(w.viewer, route))

      expect(response.status, `${route.method} ${route.path}`).toBe(403)
      expect(await response.json()).toEqual({ error: 'forbidden' })
    }

    expect(await storedRevision(w.note.id)).toBe(1)
  })

  it('answers 404 to every route in a workspace the caller is not in, and to a record named through another workspace', async () => {
    const w = await world('rec-isolation')

    for (const slug of [w.workspace.slug, 'no-such-workspace']) {
      for (const route of everyRecordRoute(slug, w.note.id, w.person.id)) {
        const response = await w.app.request(route.path, as(w.outsider, route))

        expect(response.status, `${route.method} ${route.path}`).toBe(404)
        expect(await response.json()).toEqual({ error: 'not_found' })
      }
    }

    // The outsider owns `other`, and names the note through it.
    const throughOther = everyRecordRoute(w.other.slug, w.note.id, w.person.id).filter((route) => route.path.includes(w.note.id))
    expect(throughOther).toHaveLength(7)

    for (const route of throughOther) {
      const response = await w.app.request(route.path, as(w.outsider, route))

      expect(response.status, `${route.method} ${route.path}`).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }

    expect(await storedRevision(w.note.id)).toBe(1)
  })

  it("offers as owners the workspace's own Persons, by name, at a path per workspace (ADR-0031)", async () => {
    const w = await world('rec-owners')
    const candidatesSchema = z.object({ candidates: z.array(z.object({ id: z.string(), title: z.string(), workspace: z.object({ slug: z.string() }) })) })
    const candidatesIn = (slug: string, person: SignedInPerson) => w.app.request(`/v1/workspaces/${slug}/owner-candidates`, as(person))
    const alex = { id: w.person.id, title: 'Alex rec-owners', workspace: { slug: w.workspace.slug } }

    const mine = await candidatesIn(w.workspace.slug, w.viewer)
    expect(mine.status).toBe(200)
    expect(mine.headers.get('cache-control')).toBe('no-store')
    expect(candidatesSchema.parse(await mine.json()).candidates).toEqual([alex])

    // The outsider's own workspace has no Persons, and the viewer's is out of their reach.
    expect(candidatesSchema.parse(await (await candidatesIn(w.other.slug, w.outsider)).json()).candidates).toEqual([])
    const refused = await candidatesIn(w.workspace.slug, w.outsider)
    expect(refused.status).toBe(404)
    expect(await refused.json()).toEqual({ error: 'not_found' })
    // The old organisation-wide path is gone.
    expect((await w.app.request('/v1/owner-candidates', as(w.viewer))).status).toBe(404)
  })
})

describe('listing with filters, sorts and pages', () => {
  it('filters by status, owner and a typed field, and pages in title order', async () => {
    const w = await world('rec-list')
    const post = async (overrides: Record<string, unknown>) =>
      created(await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: noteBody(w.person.id, overrides) })))
    const published = await post({ title: 'Access policy', status: 'published', fields: { topic: 'access' } })
    const privacy = await post({ title: 'Privacy policy', fields: { topic: 'privacy' } })
    const ids = async (query: string) => {
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      expect(response.status, query).toBe(200)
      return pageSchema.parse(await response.json())
    }

    expect((await ids('?type=test_note&status=published')).records.map((row) => row.id)).toEqual([published.id])
    expect((await ids('?type=test_note&field.topic=privacy')).records.map((row) => row.id)).toEqual([privacy.id])
    expect((await ids(`?type=test_note&owner=${w.person.id}&sort=title`)).records.map((row) => row.title)).toEqual([
      'Access policy',
      'Backup policy',
      'Privacy policy',
    ])

    const first = await ids('?type=test_note&sort=title&limit=2')
    expect(first.records.map((row) => row.title)).toEqual(['Access policy', 'Backup policy'])
    const second = await ids(`?type=test_note&sort=title&limit=2&cursor=${first.nextCursor ?? ''}`)
    expect(second.records.map((row) => row.title)).toEqual(['Privacy policy'])
    expect(second.nextCursor).toBeNull()

    expect((await ids('?type=test_note&title=PRIV')).records.map((row) => row.id)).toEqual([privacy.id])
  })

  it('refuses a malformed query, a bad cursor and a filter the type cannot answer', async () => {
    const w = await world('rec-list-refuse')
    const answer = async (query: string) => {
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      return { status: response.status, body: await response.json() }
    }

    expect(await answer('?colour=red')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?status=draft&status=published')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?sort=newest')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?limit=0')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await answer('?cursor=nonsense')).toEqual({ status: 400, body: { error: 'invalid_cursor' } })
    expect(await answer('?type=test_note&status=final')).toEqual({ status: 422, body: { error: 'invalid_status' } })
    expect(await answer('?type=test_note&field.pages=2')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'fields.pages' }] } })
    expect(await answer('?type=no_such_type')).toEqual({ status: 422, body: { error: 'unknown_type' } })
    expect(await answer('?sort=field:')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?sort=field:__proto__%20x')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?sort=field:topic')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'sort' }] } })
    expect(await answer('?type=test_note&sort=field:topic')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'sort' }] } })
    expect(await answer('?includeHidden=yes')).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('?includeHidden=true')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'includeHidden' }] } })
    expect(await answer('?title=%20%20')).toMatchObject({ body: { error: 'invalid_title' } })
  })

  it('sorts on a type’s date field, soonest first, with records that have none last', async () => {
    const w = await world('rec-list-field-sort')
    const post = async (title: string, fields: Record<string, string>) => {
      const response = await w.app.request(
        recordsPath(w.workspace.slug),
        as(w.editor, { method: 'POST', body: { type: 'test_event', title, status: 'planned', body: '', fields } }),
      )
      expect(response.status, title).toBe(201)
    }

    await post('Later', { startsOn: '2027-06-01' })
    await post('Undated', {})
    await post('Sooner', { startsOn: '2027-02-01' })

    const response = await w.app.request(`${recordsPath(w.workspace.slug)}?type=test_event&sort=field:startsOn`, as(w.viewer))
    expect(response.status).toBe(200)
    expect(pageSchema.parse(await response.json()).records.map((row) => row.title)).toEqual(['Sooner', 'Later', 'Undated'])
  })

  it('leaves out a type’s hidden statuses unless includeHidden=true or the status is named', async () => {
    const w = await world('rec-list-hidden')
    for (const [title, status] of [
      ['Planned', 'planned'],
      ['Held', 'held'],
    ] as const) {
      const response = await w.app.request(
        recordsPath(w.workspace.slug),
        as(w.editor, { method: 'POST', body: { type: 'test_event', title, status, body: '', fields: {} } }),
      )
      expect(response.status, title).toBe(201)
    }
    const titles = async (query: string) => {
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      expect(response.status, query).toBe(200)
      return pageSchema.parse(await response.json()).records.map((row) => row.title).toSorted()
    }

    expect(await titles('?type=test_event')).toEqual(['Planned'])
    expect(await titles('?type=test_event&includeHidden=true')).toEqual(['Held', 'Planned'])
    expect(await titles('?type=test_event&status=held')).toEqual(['Held'])
  })
})

describe('the list query', () => {
  it('reads field filters apart from the fixed parameters', () => {
    expect(listInputFromQuery(new URLSearchParams('type=project&field.kind=web&archived=true&limit=20'))).toEqual({
      type: 'project',
      fields: { kind: 'web' },
      includeArchived: true,
      limit: 20,
    })
    expect(listInputFromQuery(new URLSearchParams('field.kind=a&field.kind=b'))).toBeNull()
    expect(listInputFromQuery(new URLSearchParams('type=vendor&sort=field:renewalDate'))).toEqual({ type: 'vendor', sort: 'field:renewalDate' })
    expect(listInputFromQuery(new URLSearchParams('type=vendor&includeHidden=true'))).toEqual({ type: 'vendor', includeHidden: true })
    expect(listInputFromQuery(new URLSearchParams('type=vendor&title=acme'))).toEqual({ type: 'vendor', title: 'acme' })
    expect(listInputFromQuery(new URLSearchParams('title=a&title=b'))).toBeNull()
  })

  it('refuses a parameter named __proto__, bare or as a field, rather than dropping it', () => {
    expect(listInputFromQuery(new URLSearchParams('__proto__=x'))).toBeNull()
    expect(listInputFromQuery(new URLSearchParams('field.__proto__=x'))).toBeNull()
    expect(listInputFromQuery(new URLSearchParams('field.constructor=x&field.constructor=y'))).toBeNull()
  })
})

describe('input Postgres would refuse', () => {
  it('answers a __proto__ query parameter with 400', async () => {
    const w = await world('rec-proto')

    for (const query of ['?__proto__=x', '?type=test_note&field.__proto__=x']) {
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      expect(response.status, query).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })

  it('refuses a review date in year 0000 on create, update and in a cursor, with 400', async () => {
    const w = await world('rec-year-zero')

    const create = await w.app.request(
      recordsPath(w.workspace.slug),
      as(w.editor, { method: 'POST', body: noteBody(w.person.id, { slug: 'year-zero', reviewBy: '0000-01-01' }) }),
    )
    expect(create.status).toBe(400)
    expect(await create.json()).toMatchObject({ error: 'invalid_review_by' })

    const update = await w.app.request(
      recordsPath(w.workspace.slug, `/${w.note.id}`),
      as(w.editor, { method: 'PATCH', body: { reviewBy: '0000-12-31' }, headers: ifMatch(1) }),
    )
    expect(update.status).toBe(400)
    expect(await update.json()).toMatchObject({ error: 'invalid_review_by' })

    const cursor = encodeRecordCursor({ sort: 'review_by', reviewBy: '0000-01-01', id: w.note.id })
    const list = await w.app.request(`${recordsPath(w.workspace.slug)}?sort=review_by&cursor=${cursor}`, as(w.viewer))
    expect(list.status).toBe(400)
    expect(await list.json()).toEqual({ error: 'invalid_cursor' })
    expect(await storedRevision(w.note.id)).toBe(1)
  })

  it('refuses NUL in list filters, cursors and record text, and half a surrogate pair, with 400, never 500', async () => {
    const w = await world('rec-nul')
    const list = async (query: string) => {
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      return { status: response.status, body: await response.json() }
    }

    expect(await list('?type=test_note&status=dr%00aft')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await list('?owner=a%00b')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await list('?type=test_note&field.topic=a%00b')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'fields.topic' }] } })
    const nulTitle = encodeRecordCursor({ sort: 'title', title: 'a\u0000b', id: w.note.id })
    expect(await list(`?sort=title&cursor=${nulTitle}`)).toEqual({ status: 400, body: { error: 'invalid_cursor' } })
    const nulId = encodeRecordCursor({ sort: 'title', title: 'a', id: 'x\u0000' })
    expect(await list(`?sort=title&cursor=${nulId}`)).toEqual({ status: 400, body: { error: 'invalid_cursor' } })

    const writes: readonly (readonly [string, Record<string, unknown>])[] = [
      ['title', { title: 'Bad\u0000title', slug: 'nul-title' }],
      ['body', { body: 'Bad\u0000body', slug: 'nul-body' }],
      ['fields.topic', { fields: { topic: 'bad\u0000topic' }, slug: 'nul-field' }],
      // Half of a surrogate pair, which Postgres refuses in `jsonb`.
      ['fields.topic', { fields: { topic: 'half \ud800' }, slug: 'half-field' }],
      ['sources.0', { sources: ['half \ud800'], slug: 'half-source' }],
    ]

    for (const [path, overrides] of writes) {
      const response = await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: noteBody(w.person.id, overrides) }))
      expect(response.status, path).toBe(400)
      expect(await response.json(), path).toEqual({ error: 'invalid_input', issues: [expect.objectContaining({ path })] })
    }

    const update = await w.app.request(
      recordsPath(w.workspace.slug, `/${w.note.id}`),
      as(w.editor, { method: 'PATCH', body: { body: 'x\u0000' }, headers: ifMatch(1) }),
    )
    expect(update.status).toBe(400)
    expect(await storedRevision(w.note.id)).toBe(1)
  })

  it('answers 404, never 500, for a record id holding a NUL (VEL-544)', async () => {
    const w = await world('rec-nul-id')
    const paths = [
      recordsPath(w.workspace.slug, '/a%00b'),
      recordsPath(w.workspace.slug, '/a%00b/revisions'),
      recordsPath(w.workspace.slug, '/a%00b/revisions/1'),
      recordsPath(w.workspace.slug, '/a%00b/links'),
      '/v1/people/a%00b',
    ]

    for (const path of paths) {
      const response = await w.app.request(path, as(w.viewer))
      expect(response.status, path).toBe(404)
    }

    const archive = await w.app.request(recordsPath(w.workspace.slug, '/a%00b/archive'), as(w.editor, { method: 'POST', body: {}, headers: ifMatch(1) }))
    expect(archive.status).toBe(404)
  })

  it('filters by a tag’s name with tagName=, and answers 422 tag_invalid for a name with no tag (VEL-544)', async () => {
    const w = await world('rec-tag-name')
    const tagged = await w.app.request(`/v1/workspaces/${w.workspace.slug}/tags`, as(w.editor, { method: 'POST', body: { name: 'Library' } }))
    expect(tagged.status).toBe(201)
    const library = z.object({ tag: z.object({ id: z.string() }) }).parse(await tagged.json()).tag
    const note = await created(
      await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: noteBody(w.person.id, { slug: 'tagged', tagIds: [library.id] }) })),
    )

    const found = await w.app.request(`${recordsPath(w.workspace.slug)}?tagName=library`, as(w.viewer))
    expect(found.status).toBe(200)
    expect(pageSchema.parse(await found.json()).records.map((row) => row.id)).toEqual([note.id])

    const unknown = await w.app.request(`${recordsPath(w.workspace.slug)}?tagName=nothing`, as(w.viewer))
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toMatchObject({ error: 'tag_invalid', issues: [{ path: 'tagName' }] })
  })
})

describe('deeply nested input', () => {
  it('answers a create or update with fields nested 10,000 deep with 400, not 500, and changes nothing', async () => {
    const w = await world('rec-deep')
    // Written as text, because JSON.stringify runs out of stack at this depth on Node 24.
    const nested = `${'{"a":'.repeat(10_000)}"end"${'}'.repeat(10_000)}`
    const withNested = (request: RequestInit): RequestInit => ({ ...request, body: String(request.body).replace('"NESTED"', nested) })

    const create = await w.app.request(
      recordsPath(w.workspace.slug),
      withNested(as(w.editor, { method: 'POST', body: noteBody(w.person.id, { slug: 'deep', fields: { topic: 'x', deep: 'NESTED' } }) })),
    )
    expect(create.status).toBe(400)
    expect(await create.json()).toMatchObject({ error: 'invalid_input', issues: [{ message: 'Nested more than 64 levels deep' }] })

    const update = await w.app.request(
      recordsPath(w.workspace.slug, `/${w.note.id}`),
      withNested(as(w.editor, { method: 'PATCH', body: { fields: 'NESTED' }, headers: ifMatch(1) })),
    )
    expect(update.status).toBe(400)

    // Someone outside the workspace gets a refusal too, never a 500.
    const outsider = await w.app.request(recordsPath(w.workspace.slug), withNested(as(w.outsider, { method: 'POST', body: noteBody(w.person.id, { fields: 'NESTED' }) })))
    expect(outsider.status).toBeGreaterThanOrEqual(400)
    expect(outsider.status).toBeLessThan(500)
    expect(await storedRevision(w.note.id)).toBe(1)
  })
})

describe('a large flat input', () => {
  it('answers fields holding a million values with 400, before reading the workspace', async () => {
    const w = await world('rec-flat')
    const fields = { topic: 'x', list: new Array<number>(1_000_000).fill(0) }

    for (const person of [w.editor, w.outsider]) {
      const response = await w.app.request(recordsPath(w.workspace.slug), as(person, { method: 'POST', body: noteBody(w.person.id, { slug: 'flat', fields }) }))

      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_input', issues: [{ message: 'More than 100000 values in one request' }] })
    }
  })
})

describe('paging in title order past the longest titles', () => {
  it('follows a cursor after a 200-character title of quotes or multibyte characters', async () => {
    const w = await world('rec-long-title')
    const titles = ['a'.repeat(1) + '"'.repeat(199), '日'.repeat(200), '😀'.repeat(100), 'zz']
    const ids: string[] = []

    for (const [index, title] of titles.entries()) {
      const made = await created(
        await w.app.request(recordsPath(w.workspace.slug), as(w.editor, { method: 'POST', body: noteBody(w.person.id, { title, slug: `long-${index}` }) })),
      )
      ids.push(made.id)
    }

    const seen: string[] = []
    let cursor: string | null = null

    do {
      const query: string = `?type=test_note&sort=title&limit=1${cursor === null ? '' : `&cursor=${cursor}`}`
      const response = await w.app.request(`${recordsPath(w.workspace.slug)}${query}`, as(w.viewer))
      expect(response.status, await response.clone().text()).toBe(200)
      const page = pageSchema.parse(await response.json())
      seen.push(...page.records.map((row) => row.id))
      cursor = page.nextCursor
    } while (cursor !== null)

    // The backup note from the world, plus every long title, each once.
    expect(new Set(seen)).toEqual(new Set([...ids, w.note.id]))
    expect(seen).toHaveLength(ids.length + 1)
  })
})

describe('the production types through the routes', () => {
  it('creates a Person and a Project it owns, with documentation links', async () => {
    const app = createTestApp(database.db, silentLogger)
    const editor = await signInPerson(database.db, app, 'rec-prod-editor')
    const workspace = await createTestWorkspace(database.db, 'rec-prod')
    await addMembership(database.db, workspace.id, editor.accountId, 'owner')

    // The owner is a Person in the same workspace (ADR-0031).
    const person = await created(
      await app.request(
        recordsPath(workspace.slug),
        as(editor, {
          method: 'POST',
          body: {
            type: 'person',
            title: 'Alex Example',
            slug: `alex-${randomUUID()}`,
            status: 'active',
            body: '',
            classification: 'personal_information',
            fields: { email: uniqueEmail('rec-prod-alex') },
          },
        }),
      ),
    )
    const project = await created(
      await app.request(
        recordsPath(workspace.slug),
        as(editor, {
          method: 'POST',
          body: {
            type: 'project',
            title: 'Lumen',
            status: 'active',
            ownerId: person.id,
            body: 'The context layer.',
            fields: { summary: 'What the organisation knows.', documentationLinks: [{ label: 'Docs', url: 'https://example.com/docs' }] },
          },
        }),
      ),
    )

    expect(project).toMatchObject({ type: 'project', slug: 'lumen', classification: null, ownerId: person.id })

    const unowned = await app.request(
      recordsPath(workspace.slug),
      as(editor, { method: 'POST', body: { type: 'project', title: 'Orphan', status: 'idea', body: '', fields: {} } }),
    )
    expect(unowned.status).toBe(422)
    expect(await unowned.json()).toEqual({ error: 'owner_required' })
  })
})

describe('a Person page', () => {
  it("gives a member of the Person's workspace the Person, what they own and whether an account matches, and 404 to anyone else", async () => {
    const app = createTestApp(database.db, silentLogger)
    const member = await signInPerson(database.db, app, 'rec-page-member')
    const outsider = await signInPerson(database.db, app, 'rec-page-outsider')
    const team = await createTestWorkspace(database.db, 'rec-page-team')
    const elsewhere = await createTestWorkspace(database.db, 'rec-page-elsewhere')
    // An owner first: a workspace's first member must be one.
    await addMembership(database.db, team.id, member.accountId, 'owner')
    await addMembership(database.db, elsewhere.id, outsider.accountId, 'owner')

    const person = await created(
      await app.request(
        recordsPath(team.slug),
        as(member, {
          method: 'POST',
          body: {
            type: 'person',
            title: 'Page Person',
            slug: `page-${randomUUID()}`,
            status: 'active',
            body: '',
            classification: 'personal_information',
            fields: { email: member.email },
          },
        }),
      ),
    )
    const project = await created(
      await app.request(
        recordsPath(team.slug),
        as(member, { method: 'POST', body: { type: 'project', title: 'Owned', status: 'active', ownerId: person.id, body: '', fields: {} } }),
      ),
    )

    const page = await app.request(`/v1/people/${person.id}`, as(member))
    expect(page.status).toBe(200)
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(await page.json()).toEqual({
      person: expect.objectContaining({ id: person.id, title: 'Page Person' }),
      owned: [{ id: project.id, workspace: { id: team.id, slug: team.slug, name: team.name }, type: 'project', title: 'Owned', status: 'active', reviewBy: project.reviewBy }],
      ownedTruncated: false,
      hasAccount: true,
      kelpie: [],
    })

    for (const path of [`/v1/people/${person.id}`, `/v1/people/${project.id}`, '/v1/people/not%20an%20id']) {
      const refused = await app.request(path, as(path.endsWith(person.id) ? outsider : member))
      expect(refused.status, path).toBe(404)
    }

    expect((await app.request(`/v1/people/${person.id}`)).status).toBe(401)
  })
})

describe('Person refusals through the routes', () => {
  it('takes a Person in any workspace, and answers a taken email with 409 and a bad manager with 422', async () => {
    const app = createTestApp(database.db, silentLogger)
    const editor = await signInPerson(database.db, app, 'rec-person-refusals')
    const team = await createTestWorkspace(database.db, 'rec-person-refusals-team')
    const elsewhere = await createTestWorkspace(database.db, 'rec-person-refusals')
    await addMembership(database.db, team.id, editor.accountId, 'owner')
    await addMembership(database.db, elsewhere.id, editor.accountId, 'owner')
    const email = uniqueEmail('rec-person-refusals')
    const body = (fields: Record<string, unknown>) => ({
      type: 'person',
      title: 'Refused Person',
      slug: `refused-${randomUUID()}`,
      status: 'active',
      body: '',
      classification: 'personal_information',
      fields,
    })
    const post = async (slug: string, fields: Record<string, unknown>) => {
      const response = await app.request(recordsPath(slug), as(editor, { method: 'POST', body: body(fields) }))
      return { status: response.status, json: await response.json() }
    }

    const first = await created(await app.request(recordsPath(team.slug), as(editor, { method: 'POST', body: body({ email }) })))

    // The same address in another workspace is another Person's (ADR-0031).
    expect((await post(elsewhere.slug, { email })).status).toBe(201)
    expect(await post(team.slug, { email })).toEqual({ status: 409, json: { error: 'email_taken' } })
    expect(await post(team.slug, { email: uniqueEmail('rec-no-manager'), manager: randomUUID() })).toEqual({ status: 422, json: { error: 'manager_invalid' } })

    const loop = await app.request(
      recordsPath(team.slug, `/${first.id}`),
      as(editor, { method: 'PATCH', body: { fields: { email, manager: first.id } }, headers: { 'if-match': '"1"' } }),
    )
    expect(loop.status).toBe(422)
    expect(await loop.json()).toEqual({ error: 'manager_cycle' })
  })
})
