import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { record } from '../db/schema/index.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService, testRecordTypes } from '../testing/records.ts'
import { createRecordService, encodeRecordCursor, StoredRecordMismatchError } from './records.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function service(now?: () => Date) {
  return testRecordService(database.db, now)
}

const team = (label: string) => createRecordTeam(database.db, label)

function refusalOf(outcome: { readonly kind: string; readonly refusal?: string }): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.refusal
}

async function storedRow(id: string) {
  const [row] = await database.db.select().from(record).where(eq(record.id, id))
  return row
}

describe('creating and reading records', () => {
  it('creates a record at revision 1, with a slug from the title and a review date from the type', async () => {
    const t = await team('create')
    const records = service(() => new Date('2026-01-31T10:00:00Z'))
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    expect(created).toMatchObject({
      workspaceId: t.workspace.id,
      type: 'test_note',
      title: 'Backup policy',
      slug: 'backup-policy',
      status: 'draft',
      ownerId: t.person.id,
      body: '# Backups\n\nNightly.',
      fields: { topic: 'backups' },
      classification: 'internal',
      reviewBy: '2026-07-31',
      revision: 1,
      archivedAt: null,
    })
    expect(okValue(await records.get(t.viewer, t.workspace.slug, created.id))).toEqual(created)
  })

  it('keeps a slug and a review date the caller gives, and a null review date', async () => {
    const t = await team('create-given')
    const records = service()
    const given = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'my-slug', reviewBy: '2027-03-01' })))
    const none = okValue(await records.create(t.owner, t.workspace.slug, testNote(t, { title: 'Other', reviewBy: null })))

    expect(given).toMatchObject({ slug: 'my-slug', reviewBy: '2027-03-01' })
    expect(none.reviewBy).toBeNull()
  })

  it('logs ids only: never the title or an email address', async () => {
    const t = await team('create-log')
    const { logger, lines } = createRecordingLogger()
    const records = createRecordService({ db: database.db, registry: testRecordTypes, logger, now: () => new Date() })

    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Secret sounding title' })))
    const logged = lines.filter((line) => line.includes('records: created'))

    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain(created.id)
    expect(logged[0]).not.toContain('Secret sounding title')
    expect(logged[0]).not.toContain(t.editor.account.email)
  })
})

describe('refusing a create that breaks its type', () => {
  it('refuses an unknown type, bad fields, a status the type does not allow and a bad shape', async () => {
    const t = await team('refuse-type')
    const records = service()

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { type: 'no_such_type' })))).toBe('unknown_type')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { status: 'retired' })))).toBe('invalid_status')

    const badFields = await records.create(t.editor, t.workspace.slug, testNote(t, { fields: { topic: '', extra: true } }))
    expect(badFields).toMatchObject({ kind: 'refused', refusal: 'invalid_fields' })
    expect(badFields.kind === 'refused' ? badFields.issues.map((issue) => issue.path) : []).toEqual(
      expect.arrayContaining(['fields.topic', 'fields']),
    )
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { fields: undefined })))).toBe('invalid_fields')

    // Raw JSON from a caller can carry keys the input does not have.
    const unexpectedKey = { ...testNote(t), colour: 'red' }
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, unexpectedKey))).toBe('invalid_input')
  })

  it('refuses a missing, forbidden or unknown classification', async () => {
    const t = await team('refuse-classification')
    const records = service()

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { classification: null })))).toBe('classification_required')
    const { classification: _left, ...withoutClassification } = testNote(t)
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, withoutClassification))).toBe('classification_required')

    const person = { type: 'person', title: 'Sam', status: 'current', body: '', fields: { role: 'Ops' }, classification: 'internal' } as const
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, person))).toBe('classification_not_allowed')

    // Raw JSON from a caller can carry any string.
    const offScale = Object.assign(testNote(t), { classification: 'secret' })
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, offScale))).toBe('invalid_classification')
  })

  it('refuses a missing owner, and an owner that is not a Person or does not exist', async () => {
    const t = await team('refuse-owner')
    const records = service()
    const notAPerson = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'A note' })))

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { ownerId: null })))).toBe('owner_required')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { ownerId: notAPerson.id })))).toBe('invalid_owner')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { ownerId: randomUUID() })))).toBe('invalid_owner')
  })

  it('refuses a bad title, slug or review date, and a title that gives no slug', async () => {
    const t = await team('refuse-slug')
    const records = service()

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { title: '   ' })))).toBe('invalid_title')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'Not A Slug' })))).toBe('invalid_slug')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'double--hyphen' })))).toBe('invalid_slug')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { title: '日本' })))).toBe('slug_required')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { reviewBy: '2026-02-30' })))).toBe('invalid_review_by')
  })

  it('refuses a slug another record of the type has, even when two creates race', async () => {
    const t = await team('refuse-taken')
    const records = service()

    okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t)))).toBe('slug_taken')
    // Another type may use the same slug.
    okValue(await records.create(t.editor, t.workspace.slug, { type: 'person', title: 'Backup policy', status: 'current', body: '', fields: { role: 'x' } }))

    const racing = await Promise.all([
      records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'race' })),
      records.create(t.owner, t.workspace.slug, testNote(t, { slug: 'race' })),
    ])
    expect(racing.map((outcome) => outcome.kind).sort()).toEqual(['ok', 'refused'])
    expect(racing.find((outcome) => outcome.kind === 'refused')).toMatchObject({ refusal: 'slug_taken' })
  })
})

describe('updating with optimistic concurrency', () => {
  it('applies partial changes, replaces the fields whole and bumps the revision', async () => {
    const t = await team('update')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { fields: { topic: 'backups', pages: 3 } })))

    const updated = okValue(
      await records.update(t.editor, t.workspace.slug, created.id, {
        expectedRevision: 1,
        changes: { title: 'Backup and restore', status: 'published', fields: { topic: 'restore' }, reviewBy: null },
      }),
    )

    expect(updated).toMatchObject({
      title: 'Backup and restore',
      slug: 'backup-policy',
      status: 'published',
      fields: { topic: 'restore' },
      body: created.body,
      classification: 'internal',
      reviewBy: null,
      revision: 2,
    })
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime())
  })

  it('answers stale with the current version for an old revision, changing nothing', async () => {
    const t = await team('update-stale')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    const current = okValue(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2' } }))

    const stale = await records.update(t.owner, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'lost' } })

    expect(stale).toEqual({ kind: 'stale', current })
    expect((await storedRow(created.id))?.body).toBe('v2')
  })

  it('lets exactly one of two updates on the same revision through', async () => {
    const t = await team('update-race')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    const racing = await Promise.all([
      records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'one' } }),
      records.update(t.owner, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'two' } }),
    ])

    expect(racing.map((outcome) => outcome.kind).sort()).toEqual(['ok', 'stale'])
    expect((await storedRow(created.id))?.revision).toBe(2)
    expect((await auditEntriesAbout(database.db, created.id)).filter((entry) => entry.action === 'record.updated')).toHaveLength(1)
  })

  it('checks changes against the type, and refuses an empty change and a slug in use', async () => {
    const t = await team('update-refuse')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'taken' })))
    const change = (changes: object) => records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes })

    expect(refusalOf(await change({}))).toBe('invalid_input')
    expect(refusalOf(await change({ status: 'retired' }))).toBe('invalid_status')
    expect(refusalOf(await change({ fields: { pages: 2 } }))).toBe('invalid_fields')
    expect(refusalOf(await change({ classification: null }))).toBe('classification_required')
    expect(refusalOf(await change({ ownerId: null }))).toBe('owner_required')
    expect(refusalOf(await change({ ownerId: created.id }))).toBe('invalid_owner')
    expect(refusalOf(await change({ slug: 'taken' }))).toBe('slug_taken')
    expect((await storedRow(created.id))?.revision).toBe(1)
  })
})

describe('archiving and restoring', () => {
  it('archives and restores, bumping the revision, and lists archived records only when asked', async () => {
    const t = await team('archive')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    const archived = okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    expect(archived.archivedAt).toBeInstanceOf(Date)
    expect(archived.revision).toBe(2)

    const listed = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note' }))
    expect(listed.records).toEqual([])
    const withArchived = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', includeArchived: true }))
    expect(withArchived.records.map((row) => row.id)).toEqual([created.id])

    expect(refusalOf(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, changes: { body: 'x' } }))).toBe(
      'archived',
    )
    expect(refusalOf(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))).toBe('already_archived')
    expect(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 })).toEqual({ kind: 'stale', current: archived })

    const restored = okValue(await records.restore(t.owner, t.workspace.slug, created.id, { expectedRevision: 2 }))
    expect(restored).toMatchObject({ archivedAt: null, revision: 3 })
    expect(refusalOf(await records.restore(t.owner, t.workspace.slug, created.id, { expectedRevision: 3 }))).toBe('not_archived')
  })
})

describe('listing', () => {
  it('pages most recently updated first with an opaque cursor, by type', async () => {
    const t = await team('list')
    const records = service()
    const ids: string[] = []

    for (const index of [1, 2, 3, 4, 5]) {
      ids.push(okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: `Note ${index}` }))).id)
    }

    const first = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', limit: 2 }))
    expect(first.records.map((row) => row.id)).toEqual([ids[4], ids[3]])
    expect(first.nextCursor).not.toBeNull()

    const second = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', limit: 2, cursor: first.nextCursor ?? '' }))
    const third = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', limit: 2, cursor: second.nextCursor ?? '' }))
    expect(second.records.map((row) => row.id)).toEqual([ids[2], ids[1]])
    expect(third.records.map((row) => row.id)).toEqual([ids[0]])
    expect(third.nextCursor).toBeNull()

    const everything = okValue(await records.list(t.viewer, t.workspace.slug, {}))
    expect(everything.records.map((row) => row.id)).toEqual([...ids].reverse().concat(t.person.id))
  })

  it('refuses a bad cursor, a limit over the cap and an unknown type', async () => {
    const t = await team('list-refuse')
    const records = service()

    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { cursor: 'not-a-cursor' }))).toBe('invalid_cursor')
    const impossible = encodeRecordCursor({ updatedAt: '2026-13-45T00:00:00.000000Z', id: 'x' })
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { cursor: impossible }))).toBe('invalid_cursor')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { limit: 101 }))).toBe('invalid_input')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'no_such_type' }))).toBe('unknown_type')
  })
})

describe('workspace isolation and roles', () => {
  it('answers not_found for a record in a workspace the caller cannot reach, and never lists it', async () => {
    const mine = await team('isolation-mine')
    const theirs = await team('isolation-theirs')
    const records = service()
    const hidden = okValue(await records.create(theirs.editor, theirs.workspace.slug, testNote(theirs)))

    // Asked for in the caller's own workspace, and in the other one.
    expect(refusalOf(await records.get(mine.editor, mine.workspace.slug, hidden.id))).toBe('not_found')
    expect(refusalOf(await records.get(mine.editor, theirs.workspace.slug, hidden.id))).toBe('not_found')
    expect(refusalOf(await records.update(mine.editor, mine.workspace.slug, hidden.id, { expectedRevision: 1, changes: { body: 'x' } }))).toBe(
      'not_found',
    )
    expect(refusalOf(await records.archive(mine.editor, mine.workspace.slug, hidden.id, { expectedRevision: 1 }))).toBe('not_found')
    expect(refusalOf(await records.restore(mine.editor, theirs.workspace.slug, hidden.id, { expectedRevision: 1 }))).toBe('not_found')
    expect(okValue(await records.list(mine.editor, mine.workspace.slug, { includeArchived: true })).records.map((row) => row.id)).not.toContain(
      hidden.id,
    )
    expect(refusalOf(await records.list(mine.editor, theirs.workspace.slug, {}))).toBe('not_found')
    expect(refusalOf(await records.create(mine.editor, `no-such-${randomUUID()}`, testNote(mine)))).toBe('not_found')
    expect((await storedRow(hidden.id))?.revision).toBe(1)
  })

  it('refuses every write by a viewer as forbidden, and lets an editor write', async () => {
    const t = await team('roles')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    expect(refusalOf(await records.create(t.viewer, t.workspace.slug, testNote(t, { slug: 'viewer' })))).toBe('forbidden')
    expect(refusalOf(await records.update(t.viewer, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'x' } }))).toBe(
      'forbidden',
    )
    expect(refusalOf(await records.archive(t.viewer, t.workspace.slug, created.id, { expectedRevision: 1 }))).toBe('forbidden')
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    expect(refusalOf(await records.restore(t.viewer, t.workspace.slug, created.id, { expectedRevision: 2 }))).toBe('forbidden')
    okValue(await records.restore(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))
  })
})

describe('hard delete', () => {
  it('is not_found for anyone but a platform admin, owner included', async () => {
    const t = await team('delete-not-admin')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))

    expect(refusalOf(await records.hardDelete(t.owner, created.id, { expectedRevision: 2 }))).toBe('not_found')
    expect(await storedRow(created.id)).toBeDefined()
  })

  it('needs an archived record at the expected revision, then deletes it for good', async () => {
    const t = await team('delete-admin')
    const records = service()
    // An admin who is not a member of the workspace (ADR-0005).
    const admin = await recordCaller(database.db, 'delete-admin')
    await grantPlatformAdmin(database.db, admin.account.id)
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    expect(refusalOf(await records.hardDelete(admin, created.id, { expectedRevision: 1 }))).toBe('not_archived')
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    expect(await records.hardDelete(admin, created.id, { expectedRevision: 1 })).toEqual({ kind: 'stale', revision: 2 })
    expect(refusalOf(await records.hardDelete(admin, randomUUID(), { expectedRevision: 1 }))).toBe('not_found')

    expect(await records.hardDelete(admin, created.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })
    expect(await storedRow(created.id)).toBeUndefined()
    expect(refusalOf(await records.get(t.editor, t.workspace.slug, created.id))).toBe('not_found')
  })
})

describe('a stored record that breaks its type', () => {
  it('makes reads throw rather than answer with a guess', async () => {
    const t = await team('mismatch')
    const records = service()
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    await database.db.update(record).set({ fields: sql`'{"topic": 42}'::jsonb` }).where(eq(record.id, created.id))
    await expect(records.get(t.viewer, t.workspace.slug, created.id)).rejects.toThrow(StoredRecordMismatchError)
    await expect(records.list(t.viewer, t.workspace.slug, {})).rejects.toThrow(StoredRecordMismatchError)

    await database.db.update(record).set({ type: 'retired_type', fields: { topic: 'ok' } }).where(eq(record.id, created.id))
    await expect(records.get(t.viewer, t.workspace.slug, created.id)).rejects.toThrow(StoredRecordMismatchError)

    // Leave the workspace readable for anything that lists it later.
    await database.db.delete(record).where(eq(record.id, created.id))
  })
})

describe('the database rules on records', () => {
  it('refuses a row the service would never write', async () => {
    const t = await team('database-rules')
    const base = {
      workspaceId: t.workspace.id,
      type: 'test_note',
      title: 'Direct',
      status: 'draft',
      body: '',
      fields: {},
      revision: 1,
    }
    const insert = (overrides: object) => database.db.insert(record).values({ id: randomUUID(), slug: `s-${randomUUID()}`, ...base, ...overrides })

    await expect(insert({ title: '  ' })).rejects.toThrow()
    await expect(insert({ slug: 'Bad Slug' })).rejects.toThrow()
    await expect(insert({ classification: 'secret' })).rejects.toThrow()
    await expect(insert({ revision: 0 })).rejects.toThrow()
    await expect(insert({ fields: [] })).rejects.toThrow()
    await expect(insert({ workspaceId: randomUUID() })).rejects.toThrow()
  })
})
