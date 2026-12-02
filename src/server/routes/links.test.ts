import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { serverInstance } from '../../instance/server/settings.ts'
import { RECORD_LINK_NOTE_MAX_CHARACTERS, recordLinkChange, REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX, REVISION_SUMMARY_MAX_CHARACTERS } from '../db/schema/index.ts'
import { createTestApp, noRateLimits, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { steppingClock, testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { LINK_REQUEST_MAX_BYTES } from './links.ts'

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

const createdRecordSchema = z.object({ record: z.object({ id: z.string() }) })
const linkSchema = z.object({
  id: z.string().nullable(),
  derived: z.boolean(),
  kind: z.string(),
  label: z.string(),
  direction: z.enum(['outgoing', 'incoming']),
  note: z.string().nullable(),
  far: z.union([
    z.object({ restricted: z.literal(true), workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }), personName: z.string().nullable() }).strict(),
    z
      .object({
        restricted: z.literal(false),
        id: z.string(),
        workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
        type: z.string(),
        title: z.string(),
        status: z.string(),
        archived: z.boolean(),
      })
      .strict(),
  ]),
})
const linksSchema = z.object({ outgoing: z.array(linkSchema), incoming: z.array(linkSchema), truncated: z.boolean() })
const createdLinkSchema = z.object({ link: linkSchema })

const SECRET_TITLE = 'Secret route title'
const SECRET_TOPIC = 'secret-route-topic'

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly other: TestWorkspace
  /** Editor in `workspace`. */
  readonly editor: SignedInPerson
  /** Viewer in `workspace` only. */
  readonly viewer: SignedInPerson
  /** Editor in `workspace`, viewer in `other`. */
  readonly cross: SignedInPerson
  /** Owner of `other`, and a viewer in `workspace`. */
  readonly otherOwner: SignedInPerson
  readonly personId: string
  readonly noteA: string
  readonly secondA: string
  /** In `other`. */
  readonly noteB: string
}

function recordsPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records${suffix}`
}

function linksPath(slug: string, recordId: string, suffix = ''): string {
  return recordsPath(slug, `/${recordId}/links${suffix}`)
}

async function createRecord(app: Hono, person: SignedInPerson, slug: string, body: Record<string, unknown>): Promise<string> {
  const response = await app.request(recordsPath(slug), as(person, { method: 'POST', body }))

  expect(response.status, await response.clone().text()).toBe(201)
  return createdRecordSchema.parse(await response.json()).record.id
}

async function world(label: string, linkClock: () => Date = () => new Date()): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes, noRateLimits, linkClock)
  // One at a time: each sign-in stubs Google's token endpoint with its own claims.
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const cross = await signInPerson(database.db, app, `${label}-cross`)
  const otherOwner = await signInPerson(database.db, app, `${label}-other-owner`)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  const workspace = await createTestWorkspace(database.db, `${label}-a`)
  const other = await createTestWorkspace(database.db, `${label}-b`)
  const directory = await ensureDirectoryWorkspace(database.db)
  await addMembership(database.db, workspace.id, editor.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, workspace.id, cross.accountId, 'editor')
  await addMembership(database.db, workspace.id, otherOwner.accountId, 'viewer')
  await addMembership(database.db, other.id, otherOwner.accountId, 'owner')
  await addMembership(database.db, other.id, cross.accountId, 'viewer')
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')

  const personId = await createRecord(app, directoryOwner, directory.slug, {
    type: 'person',
    title: `Owner ${label}`,
    slug: `owner-${randomUUID()}`,
    status: 'current',
    body: '',
    fields: { role: 'Engineer' },
  })
  const note = (title: string, overrides: Record<string, unknown> = {}) => ({
    type: 'test_note',
    title,
    status: 'draft',
    ownerId: personId,
    body: '',
    fields: { topic: 'backups' },
    classification: 'internal',
    ...overrides,
  })
  const noteA = await createRecord(app, editor, workspace.slug, note('Note A'))
  const secondA = await createRecord(app, editor, workspace.slug, note('Second A'))
  const noteB = await createRecord(app, otherOwner, other.slug, note(SECRET_TITLE, { status: 'published', fields: { topic: SECRET_TOPIC } }))

  return { app, workspace, other, editor, viewer, cross, otherOwner, personId, noteA, secondA, noteB }
}

describe('link routes without a session', () => {
  it('answer 401', async () => {
    const w = await world('link-signed-out')
    const routes = [
      { path: linksPath(w.workspace.slug, w.noteA), method: 'GET' },
      { path: linksPath(w.workspace.slug, w.noteA), method: 'POST' },
      { path: linksPath(w.workspace.slug, w.noteA, `/${randomUUID()}`), method: 'DELETE' },
      { path: '/v1/link-targets?type=test_note', method: 'GET' },
      { path: recordsPath(w.workspace.slug, `/${w.noteA}/link-changes`), method: 'GET' },
    ]

    for (const route of routes) {
      const response = await w.app.request(route.path, { method: route.method })

      expect(response.status, `${route.method} ${route.path}`).toBe(401)
      expect(await response.json()).toEqual({ error: 'unauthenticated' })
    }
  })
})

describe('making, reading and removing a link', () => {
  it('answers 201 with the link, shows it on both records with no caching, and removes it with 204', async () => {
    const w = await world('link-basic')
    const created = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.editor, { method: 'POST', body: { targetId: w.secondA, kind: 'relates_to', note: 'Shared backups' } }),
    )

    expect(created.status, await created.clone().text()).toBe(201)
    const { link } = createdLinkSchema.parse(await created.json())
    expect(link).toMatchObject({ kind: 'relates_to', label: 'Relates to', direction: 'outgoing', note: 'Shared backups', far: { id: w.secondA, title: 'Second A' } })

    const fromTarget = await w.app.request(linksPath(w.workspace.slug, w.secondA), as(w.viewer))
    expect(fromTarget.status).toBe(200)
    expect(fromTarget.headers.get('cache-control')).toBe('no-store')
    const incoming = linksSchema.parse(await fromTarget.json()).incoming.filter((entry) => !entry.derived)
    expect(incoming).toMatchObject([{ id: link.id, label: 'Related from', direction: 'incoming', far: { id: w.noteA, title: 'Note A' } }])

    const removed = await w.app.request(linksPath(w.workspace.slug, w.noteA, `/${link.id ?? ''}`), as(w.editor, { method: 'DELETE' }))
    expect(removed.status).toBe(204)

    const again = await w.app.request(linksPath(w.workspace.slug, w.noteA, `/${link.id ?? ''}`), as(w.editor, { method: 'DELETE' }))
    expect(again.status).toBe(404)
    expect(await again.json()).toEqual({ error: 'not_found' })
  })

  it('keeps a summary and sources sent with a create or a removal, and refuses a removal body of the wrong shape (VEL-545)', async () => {
    const w = await world('link-provenance')
    const provenance = { summary: 'They share a backup plan', sources: ['https://example.com/backups'] }
    const created = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.editor, { method: 'POST', body: { targetId: w.secondA, kind: 'relates_to', ...provenance } }),
    )
    expect(created.status, await created.clone().text()).toBe(201)
    const { link } = createdLinkSchema.parse(await created.json())
    const linkPath = linksPath(w.workspace.slug, w.noteA, `/${link.id ?? ''}`)

    const wrongShape = await w.app.request(linkPath, as(w.editor, { method: 'DELETE', body: { reason: 'no longer related' } }))
    expect(wrongShape.status).toBe(400)
    expect(await wrongShape.json()).toEqual({ error: 'invalid_request' })

    const removed = await w.app.request(linkPath, as(w.editor, { method: 'DELETE', body: { summary: 'Not related after all', sources: ['VEL-545'] } }))
    expect(removed.status).toBe(204)

    const rows = await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.linkId, link.id ?? ''))
    expect(rows.map((row) => [row.action, row.surface, row.summary, row.sources]).sort()).toEqual(
      [
        ['created', 'ui', provenance.summary, provenance.sources],
        ['deleted', 'ui', 'Not related after all', ['VEL-545']],
      ].sort(),
    )
  })

  it('links across workspaces for an editor of the source who only views the target', async () => {
    const w = await world('link-cross')
    const created = await w.app.request(linksPath(w.workspace.slug, w.noteA), as(w.cross, { method: 'POST', body: { targetId: w.noteB, kind: 'relates_to' } }))

    expect(created.status).toBe(201)
    expect(createdLinkSchema.parse(await created.json()).link.far).toMatchObject({ restricted: false, id: w.noteB, workspace: { id: w.other.id } })
  })

  it('refuses a change from another origin, before reading it', async () => {
    const w = await world('link-origin')
    const init = as(w.editor, { method: 'POST', body: { targetId: w.secondA, kind: 'relates_to' }, headers: {} })
    const response = await w.app.request(linksPath(w.workspace.slug, w.noteA), { ...init, headers: { ...init.headers, origin: 'https://evil.example' } })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })
})

describe('link refusals', () => {
  it('answers each refusal with its status', async () => {
    const w = await world('link-refusals')
    const post = (person: SignedInPerson, recordId: string, body: unknown) => w.app.request(linksPath(w.workspace.slug, recordId), as(person, { method: 'POST', body }))
    const expectRefusal = async (response: Response, status: number, error: string) => {
      expect(response.status, error).toBe(status)
      expect(await response.json()).toMatchObject({ error })
    }

    await expectRefusal(await post(w.viewer, w.noteA, { targetId: w.secondA, kind: 'relates_to' }), 403, 'forbidden')
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.noteB, kind: 'relates_to' }), 404, 'not_found')
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.secondA, kind: 'about' }), 422, 'unknown_link_kind')
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.noteA, kind: 'relates_to' }), 422, 'self_link')
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.secondA, kind: 'relates_to', note: 'n'.repeat(501) }), 400, 'invalid_input')
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.secondA }), 400, 'invalid_request')
    await expectRefusal(await post(w.editor, randomUUID(), { targetId: w.secondA, kind: 'relates_to' }), 404, 'not_found')

    expect((await post(w.editor, w.noteA, { targetId: w.secondA, kind: 'relates_to' })).status).toBe(201)
    await expectRefusal(await post(w.editor, w.noteA, { targetId: w.secondA, kind: 'relates_to' }), 409, 'link_exists')

    const archived = await w.app.request(recordsPath(w.workspace.slug, `/${w.secondA}/archive`), as(w.editor, { method: 'POST', headers: { 'if-match': '"1"' } }))
    expect(archived.status).toBe(200)
    await expectRefusal(await post(w.editor, w.secondA, { targetId: w.noteA, kind: 'relates_to' }), 409, 'archived')

    const unreachable = await w.app.request(linksPath(w.other.slug, w.noteB), as(w.editor))
    await expectRefusal(unreachable, 404, 'not_found')
  })

  it('refuses a body far larger than any link with 413', async () => {
    const w = await world('link-too-large')
    const response = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.editor, { method: 'POST', body: { targetId: w.secondA, kind: 'relates_to', note: 'n'.repeat(LINK_REQUEST_MAX_BYTES) } }),
    )

    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ error: 'too_large' })
  })

  it('accepts the most provenance a write may carry, on a create and a removal, in three-byte characters (VEL-545)', async () => {
    const w = await world('link-max-provenance')
    // '€' is three bytes in UTF-8: the largest of these bodies is well over the old 16 KiB limit.
    const provenance = {
      summary: '€'.repeat(REVISION_SUMMARY_MAX_CHARACTERS),
      sources: Array.from({ length: REVISION_SOURCES_MAX }, () => '€'.repeat(REVISION_SOURCE_MAX_CHARACTERS)),
    }
    const created = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.editor, { method: 'POST', body: { targetId: w.secondA, kind: 'relates_to', note: '€'.repeat(RECORD_LINK_NOTE_MAX_CHARACTERS), ...provenance } }),
    )
    expect(created.status, await created.clone().text()).toBe(201)
    const { link } = createdLinkSchema.parse(await created.json())

    const removed = await w.app.request(linksPath(w.workspace.slug, w.noteA, `/${link.id ?? ''}`), as(w.editor, { method: 'DELETE', body: provenance }))
    expect(removed.status).toBe(204)
  })
})

describe('a far end the caller cannot see, through the API', () => {
  it('carries only its workspace, and a current Person\'s name: no id, type, title, status, fields, archive state or restricted note', async () => {
    const w = await world('link-leak')
    const outgoing = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.cross, { method: 'POST', body: { targetId: w.noteB, kind: 'relates_to', note: 'Visible note' } }),
    )
    expect(outgoing.status).toBe(201)
    const incoming = await w.app.request(
      linksPath(w.other.slug, w.noteB),
      as(w.otherOwner, { method: 'POST', body: { targetId: w.noteA, kind: 'relates_to', note: 'Secret incoming note' } }),
    )
    expect(incoming.status).toBe(201)
    const incomingId = createdLinkSchema.parse(await incoming.json()).link.id ?? ''
    expect(incomingId).not.toBe('')
    const archived = await w.app.request(recordsPath(w.other.slug, `/${w.noteB}/archive`), as(w.otherOwner, { method: 'POST', headers: { 'if-match': '"1"' } }))
    expect(archived.status).toBe(200)

    const response = await w.app.request(linksPath(w.workspace.slug, w.noteA), as(w.viewer))
    expect(response.status).toBe(200)
    const text = await response.text()

    for (const secret of [w.noteB, incomingId, SECRET_TITLE, SECRET_TOPIC, 'published', 'Secret incoming note', w.personId, '"archived"']) {
      expect(text, secret).not.toContain(secret)
    }

    const parsed = linksSchema.parse(JSON.parse(text))
    const ends = [...parsed.outgoing, ...parsed.incoming]
    // The owner, in the person directory, and both links: each restricted, with its workspace. The owner is a
    // current Person, so their name shows too (decision 22); the other records carry nothing more.
    expect(ends.map((link) => link.far)).toEqual([
      { restricted: true, workspace: expect.objectContaining({ slug: serverInstance.personDirectory.slug }), personName: 'Owner link-leak' },
      { restricted: true, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name }, personName: null },
      { restricted: true, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name }, personName: null },
    ])
    expect(parsed.outgoing.find((link) => !link.derived)?.note).toBe('Visible note')
    // A link from a source the caller cannot see has no id; one from a source they can see keeps it.
    expect(parsed.incoming.map((link) => link.id)).toEqual([null])
    expect(parsed.outgoing.find((link) => !link.derived)?.id).toEqual(expect.any(String))
  })
})

describe('link targets', () => {
  it('lists current records of a type in the workspaces the caller reaches', async () => {
    const w = await world('link-targets')
    const targetsSchema = z.object({ targets: z.array(z.object({ id: z.string(), title: z.string(), workspace: z.object({ slug: z.string() }) })), truncated: z.boolean() })

    const forCross = await w.app.request('/v1/link-targets?type=test_note', as(w.cross))
    expect(forCross.status).toBe(200)
    expect(forCross.headers.get('cache-control')).toBe('no-store')
    expect(targetsSchema.parse(await forCross.json()).targets.map((target) => target.id)).toEqual(expect.arrayContaining([w.noteA, w.secondA, w.noteB]))

    const forViewer = await w.app.request('/v1/link-targets?type=test_note', as(w.viewer))
    const viewerText = await forViewer.text()
    expect(viewerText).not.toContain(w.noteB)
    expect(viewerText).not.toContain(SECRET_TITLE)
  })

  it('refuses an unknown type with 422, and a missing, repeated or unexpected parameter with 400', async () => {
    const w = await world('link-targets-refused')

    const unknown = await w.app.request('/v1/link-targets?type=no_such_type', as(w.viewer))
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({ error: 'unknown_type' })

    for (const query of ['', '?type=test_note&type=person', '?type=test_note&colour=red', '?__proto__=x&type=test_note']) {
      const response = await w.app.request(`/v1/link-targets${query}`, as(w.viewer))
      expect(response.status, query).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })
})

describe('link changes (VEL-581)', () => {
  const changesSchema = z.object({
    changes: z.array(
      z
        .object({
          id: z.string().nullable(),
          action: z.enum(['created', 'deleted']),
          kind: z.string(),
          label: z.string(),
          direction: z.enum(['outgoing', 'incoming']),
          createdAt: z.iso.datetime(),
          far: z.record(z.string(), z.unknown()),
          provenance: z
            .object({
              actor: z.object({ kind: z.string(), accountId: z.string().nullable(), name: z.string().nullable(), credential: z.null() }).strict(),
              surface: z.string(),
              summary: z.string().nullable(),
              sources: z.array(z.string()),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
    nextCursor: z.string().nullable(),
  })

  function changesPath(slug: string, recordId: string, query = ''): string {
    return recordsPath(slug, `/${recordId}/link-changes${query}`)
  }

  it('lists who linked and unlinked what, newest first, with a restricted far end by its workspace only, and pages with a cursor', async () => {
    // Each change a millisecond after the last, so their order is set.
    const w = await world('link-changes-route', steppingClock())
    const made = await w.app.request(
      linksPath(w.workspace.slug, w.noteA),
      as(w.cross, { method: 'POST', body: { targetId: w.noteB, kind: 'relates_to', summary: 'Same supplier', sources: ['VEL-581'] } }),
    )
    expect(made.status).toBe(201)
    const linkId = createdLinkSchema.parse(await made.json()).link.id ?? ''
    expect((await w.app.request(linksPath(w.workspace.slug, w.noteA, `/${linkId}`), as(w.cross, { method: 'DELETE' }))).status).toBe(204)

    const response = await w.app.request(changesPath(w.workspace.slug, w.noteA), as(w.viewer))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.clone().text()
    expect(text).not.toContain(w.noteB)
    expect(text).not.toContain(SECRET_TITLE)

    const page = changesSchema.parse(await response.json())
    expect(page.nextCursor).toBeNull()
    expect(page.changes.map((change) => [change.action, change.label, change.direction])).toEqual([
      ['deleted', 'Relates to', 'outgoing'],
      ['created', 'Relates to', 'outgoing'],
    ])
    expect(page.changes[1]?.far).toEqual({ deleted: false, restricted: true, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name }, personName: null })
    expect(page.changes[1]?.provenance).toEqual({
      actor: { kind: 'account', accountId: w.cross.accountId, name: expect.any(String), credential: null },
      surface: 'ui',
      summary: 'Same supplier',
      sources: ['VEL-581'],
    })

    const first = changesSchema.parse(await (await w.app.request(changesPath(w.workspace.slug, w.noteA, '?limit=1'), as(w.viewer))).json())
    expect(first.changes.map((change) => change.action)).toEqual(['deleted'])
    const cursor = first.nextCursor ?? ''
    const second = changesSchema.parse(await (await w.app.request(changesPath(w.workspace.slug, w.noteA, `?limit=1&cursor=${encodeURIComponent(cursor)}`), as(w.viewer))).json())
    expect(second.changes.map((change) => change.action)).toEqual(['created'])
    expect(second.nextCursor).toBeNull()
  })

  it('answers 404 for a record the caller cannot reach, and 400 for a bad cursor, limit or parameter', async () => {
    const w = await world('link-changes-refused')

    for (const path of [changesPath(w.other.slug, w.noteB), changesPath(w.workspace.slug, w.noteB), changesPath(w.workspace.slug, randomUUID())]) {
      const response = await w.app.request(path, as(w.viewer))
      expect(response.status, path).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }

    const badCursor = await w.app.request(changesPath(w.workspace.slug, w.noteA, '?cursor=not-a-cursor'), as(w.viewer))
    expect(badCursor.status).toBe(400)
    expect(await badCursor.json()).toMatchObject({ error: 'invalid_input' })

    for (const query of ['?limit=0', '?limit=101', '?limit=x', '?colour=red', '?limit=1&limit=2', `?cursor=${'x'.repeat(200)}`]) {
      const response = await w.app.request(changesPath(w.workspace.slug, w.noteA, query), as(w.viewer))
      expect(response.status, query).toBe(400)
    }
  })
})
