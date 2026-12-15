import { randomUUID } from 'node:crypto'

import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { classifyRecordConstraint } from '../db/recordConstraints.ts'
import { platformAdmin as platformAdminTable, record, workspaceMember } from '../db/schema/index.ts'
import { RECORD_BODY_MAX_CHARACTERS, RECORD_FIELDS_MAX_BYTES } from '../records/recordRules.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testLinkService, testNote, testRecordService, testRecordTypes, startTransactionOnOwnConnection, waitUntilWaitingOnLock, withStepBeforeTransaction, withTransactionSteps } from '../testing/records.ts'
import type { BlockedTransaction } from '../testing/records.ts'
import { createRecordService, encodeRecordCursor, StoredRecordMismatchError } from './records.ts'
import type {} from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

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
    expect(logged[0]).not.toContain(t.editor.actor.account.email)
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

  it('refuses a hidden character in a title, and keeps line feeds and tabs in a body while refusing other hidden characters', async () => {
    const t = await team('refuse-hidden-text')
    const records = service()

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Lab\u202Eel' })))).toBe('invalid_title')
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { body: 'a\u200Bb' })))).toBe('invalid_input')
    expect(okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Tabs and lines', body: 'One\n\tTwo' }))).body).toBe('One\n\tTwo')
  })

  it('refuses a slug another record of the type has, even when two creates race', async () => {
    const t = await team('refuse-taken')
    const records = service()

    okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t)))).toBe('slug_taken')
    // Another type may use the same slug in its own workspace.
    okValue(
      await records.create(t.owner, t.workspace.slug, {
        type: 'person',
        title: 'Backup policy',
        slug: `backup-policy-${randomUUID()}`,
        status: 'current',
        body: '',
        fields: { role: 'x' },
      }),
    )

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

    // Every type: the team's Person, made first, lives in the workspace too (ADR-0031).
    const everything = okValue(await records.list(t.viewer, t.workspace.slug, {}))
    expect(everything.records.map((row) => row.id)).toEqual([...[...ids].reverse(), t.person.id])
  })

  it('refuses a bad cursor, a limit over the cap and an unknown type', async () => {
    const t = await team('list-refuse')
    const records = service()

    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { cursor: 'not-a-cursor' }))).toBe('invalid_cursor')
    const impossible = encodeRecordCursor({ sort: 'updated', updatedAt: '2026-13-45T00:00:00.000000Z', id: 'x' })
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { cursor: impossible }))).toBe('invalid_cursor')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { limit: 101 }))).toBe('invalid_input')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'no_such_type' }))).toBe('unknown_type')
  })
})

describe('listing with filters and sorts', () => {
  it('filters by status, owner and a typed field, together with the type', async () => {
    const t = await team('list-filter')
    const records = service()
    const role = `ops-${randomUUID()}`
    const other = okValue(
      await records.create(t.owner, t.workspace.slug, {
        type: 'person',
        title: 'Sam Other',
        slug: `sam-${randomUUID()}`,
        status: 'current',
        body: '',
        fields: { role },
      }),
    )
    const draft = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Draft one' })))
    const published = okValue(
      await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Published one', status: 'published', fields: { topic: 'privacy' } })),
    )
    const otherOwner = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title: 'Sam owns this', ownerId: other.id })))
    const ids = (input: Parameters<typeof records.list>[2]) =>
      records.list(t.viewer, t.workspace.slug, input).then((outcome) => okValue(outcome).records.map((row) => row.id))

    expect(await ids({ type: 'test_note', status: 'published' })).toEqual([published.id])
    expect(await ids({ type: 'test_note', ownerId: other.id })).toEqual([otherOwner.id])
    expect(await ids({ type: 'test_note', fields: { topic: 'privacy' } })).toEqual([published.id])
    expect(await ids({ type: 'test_note', status: 'draft', fields: { topic: 'backups' } })).toEqual([otherOwner.id, draft.id])
    const persons = okValue(await records.list(t.owner, t.workspace.slug, { type: 'person', fields: { role } })).records
    expect(persons.map((row) => row.id)).toEqual([other.id])
  })

  it('refuses a filter the type cannot answer, rather than giving an empty page', async () => {
    const t = await team('list-filter-refuse')
    const records = service()
    const refusalFor = async (input: Parameters<typeof records.list>[2]) => refusalOf(await records.list(t.viewer, t.workspace.slug, input))

    expect(await refusalFor({ type: 'test_note', status: 'current' })).toBe('invalid_status')
    // A number field, a field the type does not have, and a field filter with no type.
    expect(await refusalFor({ type: 'test_note', fields: { pages: '3' } })).toBe('invalid_input')
    expect(await refusalFor({ type: 'test_note', fields: { constructor: 'x' } })).toBe('invalid_input')
    expect(await refusalFor({ fields: { topic: 'backups' } })).toBe('invalid_input')
    expect(await refusalFor({ type: 'test_note', fields: { "topic'; drop table record; --": 'x' } })).toBe('invalid_input')
  })

  it('sorts by title and by review date, paging each with its own cursor', async () => {
    const t = await team('list-sort')
    const records = service()
    const make = async (title: string, reviewBy: string | null) =>
      okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title, reviewBy }))).id
    const charlie = await make('Charlie', '2027-03-01')
    const alpha = await make('Alpha', null)
    const bravo = await make('Bravo', '2027-01-01')
    const delta = await make('Delta', '2027-01-01')
    const echo = await make('Echo', null)

    const all = async (sort: 'title' | 'review_by') => {
      const seen: string[] = []
      let cursor: string | null = null

      do {
        const page: { records: readonly { id: string }[]; nextCursor: string | null } = okValue(
          await records.list(t.viewer, t.workspace.slug, { type: 'test_note', sort, limit: 2, ...(cursor === null ? {} : { cursor }) }),
        )
        seen.push(...page.records.map((row) => row.id))
        cursor = page.nextCursor
      } while (cursor !== null)

      return seen
    }

    expect(await all('title')).toEqual([alpha, bravo, charlie, delta, echo])
    // Ties on the date, and the undated, keep id order, so no record repeats or goes missing.
    const byReview = await all('review_by')
    expect(byReview.slice(0, 2).sort()).toEqual([bravo, delta].sort())
    expect(byReview[2]).toBe(charlie)
    expect(byReview.slice(3).sort()).toEqual([alpha, echo].sort())
  })

  it('finds records by part of the title, ignoring case, with % and _ and \\ matching themselves (VEL-544)', async () => {
    const t = await team('list-title')
    const elsewhere = await team('list-title-elsewhere')
    const records = service()
    const make = async (title: string) => okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title }))).id
    const hosting = await make('Acme Hosting')
    const mail = await make('acme mail')
    const percent = await make('100% uptime')
    const underscore = await make('snake_case vendor')
    const backslash = await make('C:\\backups')
    await make('Other vendor')
    okValue(await records.create(elsewhere.editor, elsewhere.workspace.slug, testNote(elsewhere, { title: 'Acme elsewhere' })))
    const ids = async (title: string) =>
      okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', title, sort: 'title' })).records.map((row) => row.id)

    expect(await ids('ACME')).toEqual([hosting, mail])
    expect(await ids('  hosting ')).toEqual([hosting])
    expect(await ids('%')).toEqual([percent])
    expect(await ids('e_c')).toEqual([underscore])
    expect(await ids('_')).toEqual([underscore])
    expect(await ids('\\b')).toEqual([backslash])
    expect(await ids('no such title')).toEqual([])
  })

  it('refuses a title filter that is blank or too long (VEL-544)', async () => {
    const t = await team('list-title-refuse')
    const records = service()

    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', title: '   ' }))).toBe('invalid_title')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', title: 'x'.repeat(201) }))).toBe('invalid_title')
  })

  it('refuses a cursor from a page in another order', async () => {
    const t = await team('list-sort-cursor')
    const records = service()

    for (const title of ['One', 'Two']) {
      okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { title })))
    }

    const byTitle = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', sort: 'title', limit: 1 }))

    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', cursor: byTitle.nextCursor ?? '' }))).toBe('invalid_cursor')
  })
})

describe('owner names (VEL-544)', () => {
  it('names a Person the caller can read, archived or not, and never one outside their scope (ADR-0031)', async () => {
    const t = await team('owner-names')
    const other = await team('owner-names-other')
    const records = service()
    const madeUp = randomUUID()

    expect(await records.ownerNames(t.viewer, [t.person.id, madeUp, 'bad\u0000id'])).toEqual(new Map([[t.person.id, 'Alex Example']]))
    expect(await records.ownerNames(t.viewer, [])).toEqual(new Map())
    // A current Person in a workspace the caller cannot reach is not named.
    expect(await records.ownerNames(t.viewer, [other.person.id])).toEqual(new Map())

    okValue(await records.archive(t.owner, t.workspace.slug, t.person.id, { expectedRevision: t.person.revision }))

    expect(await records.ownerNames(t.viewer, [t.person.id])).toEqual(new Map([[t.person.id, 'Alex Example']]))
  })

  it('names only Persons, never another record the caller can read', async () => {
    const t = await team('owner-names-type')
    const records = service()
    const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))

    expect(await records.ownerNames(t.viewer, [note.id])).toEqual(new Map())
  })
})

describe('a revision\'s owner name (ADR-0031)', () => {
  it('names a current Person the caller can read, and neither an owner outside their scope nor an archived one', async () => {
    const t = await team('revision-owner')
    const other = await team('revision-owner-other')
    const records = service()
    const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    expect(okValue(await records.getRevision(t.viewer, t.workspace.slug, note.id, 1)).owner).toEqual({ id: t.person.id, name: 'Alex Example' })

    // A record left from before ADR-0031, owned by a Person in another workspace. The service now refuses such a write.
    await database.db.update(record).set({ ownerId: other.person.id }).where(eq(record.id, note.id))
    okValue(await records.update(t.editor, t.workspace.slug, note.id, { expectedRevision: 1, changes: { title: 'Backup policy, again' } }))
    expect(okValue(await records.getRevision(t.viewer, t.workspace.slug, note.id, 2)).owner).toEqual({ id: other.person.id, name: null })

    // An archived owner the caller can read is not named either.
    const second = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'second' })))
    okValue(await records.archive(t.owner, t.workspace.slug, t.person.id, { expectedRevision: t.person.revision }))
    expect(okValue(await records.getRevision(t.viewer, t.workspace.slug, second.id, 1)).owner).toEqual({ id: t.person.id, name: null })
  })
})

describe('record ids Postgres cannot store (VEL-544)', () => {
  it('answers not_found for an id holding a NUL, on every call that takes a record id, without asking Postgres', async () => {
    const t = await team('nul-ids')
    const records = service()
    const links = testLinkService(database.db)
    const bad = 'a\u0000b'

    expect(refusalOf(await records.get(t.viewer, t.workspace.slug, bad))).toBe('not_found')
    expect(refusalOf(await records.getPerson(t.owner, bad))).toBe('not_found')
    expect(refusalOf(await records.listRevisions(t.viewer, t.workspace.slug, bad, {}))).toBe('not_found')
    expect(refusalOf(await records.getRevision(t.viewer, t.workspace.slug, bad, 1))).toBe('not_found')
    expect(refusalOf(await records.update(t.editor, t.workspace.slug, bad, { expectedRevision: 1, changes: { title: 'x' } }))).toBe('not_found')
    expect(refusalOf(await records.archive(t.editor, t.workspace.slug, bad, { expectedRevision: 1 }))).toBe('not_found')
    expect(refusalOf(await records.restore(t.editor, t.workspace.slug, bad, { expectedRevision: 1 }))).toBe('not_found')
    expect(refusalOf(await records.revert(t.editor, t.workspace.slug, bad, { expectedRevision: 2, toRevision: 1 }))).toBe('not_found')
    expect(refusalOf(await records.get(t.viewer, t.workspace.slug, 'x'.repeat(201)))).toBe('not_found')

    expect(await links.listForRecord(t.viewer, t.workspace.slug, bad)).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(await links.create(t.editor, t.workspace.slug, bad, { targetId: t.person.id, kind: 'about' })).toMatchObject({ kind: 'refused', refusal: 'not_found' })
  })
})

describe('owner candidates', () => {
  it("lists the workspace's current Persons, by name, to any member, and refuses a workspace the caller cannot reach", async () => {
    const mine = await team('owners-mine')
    const other = await team('owners-other')
    const records = service()
    const person = (title: string, status: string) =>
      records.create(mine.owner, mine.workspace.slug, { type: 'person', title, slug: `person-${randomUUID()}`, status, body: '', fields: { role: 'x' } })
    const current = okValue(await person('Bea Current', 'current'))
    const left = okValue(await person('Archie Left', 'former'))
    okValue(await records.archive(mine.owner, mine.workspace.slug, left.id, { expectedRevision: 1 }))

    const candidates = okValue(await records.listOwnerCandidates(mine.viewer, mine.workspace.slug))

    expect(candidates.map((candidate) => candidate.id)).toEqual([mine.person.id, current.id])
    expect(candidates.find((candidate) => candidate.id === current.id)).toEqual({
      id: current.id,
      title: 'Bea Current',
      workspace: { id: mine.workspace.id, slug: mine.workspace.slug, name: mine.workspace.name },
    })

    // Another workspace's Persons are its own (ADR-0031).
    expect(okValue(await records.listOwnerCandidates(other.viewer, other.workspace.slug)).map((candidate) => candidate.id)).toEqual([other.person.id])
    expect(refusalOf(await records.listOwnerCandidates(other.viewer, mine.workspace.slug))).toBe('not_found')
    expect(refusalOf(await records.listOwnerCandidates(await recordCaller(database.db, 'owners-nobody'), mine.workspace.slug))).toBe('not_found')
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
    await grantPlatformAdmin(database.db, admin.actor.account.id)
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

    // Drizzle wraps the database's error, which is the cause.
    const refusedBy = (constraint: string) => ({ cause: { constraint_name: constraint } })

    await expect(insert({ title: '  ' })).rejects.toMatchObject(refusedBy('record_title_check'))
    await expect(insert({ slug: 'Bad Slug' })).rejects.toMatchObject(refusedBy('record_slug_check'))
    await expect(insert({ classification: 'secret' })).rejects.toMatchObject(refusedBy('record_classification_check'))
    await expect(insert({ revision: 0 })).rejects.toMatchObject(refusedBy('record_revision_check'))
    await expect(insert({ fields: [] })).rejects.toMatchObject(refusedBy('record_fields_check'))
    await expect(insert({ workspaceId: randomUUID() })).rejects.toMatchObject(refusedBy('record_workspace_id_workspace_id_fk'))
    await expect(insert({ ownerId: randomUUID() })).rejects.toMatchObject(refusedBy('record_owner_id_record_id_fk'))
  })
})

/** An account that is a platform admin and a member of no workspace. */
async function platformAdmin(label: string): Promise<AccountRecordCaller> {
  const admin = await recordCaller(database.db, label)

  await grantPlatformAdmin(database.db, admin.actor.account.id)
  return admin
}

describe('hard-deleting a Person who owns records', () => {
  it('refuses while a record names them as owner, and changes nothing', async () => {
    const t = await team('owner-in-use')
    const records = service()
    const admin = await platformAdmin('owner-in-use-admin')
    const owned = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records.archive(t.owner, t.workspace.slug, t.person.id, { expectedRevision: 1 }))

    const outcome = await records.hardDelete(admin, t.person.id, { expectedRevision: 2 })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'owner_in_use' })
    expect(await storedRow(t.person.id)).toMatchObject({ revision: 2 })
    expect(await storedRow(owned.id)).toMatchObject({ ownerId: t.person.id, revision: 1 })
    expect((await auditEntriesAbout(database.db, t.person.id)).map((entry) => entry.action)).toEqual(['record.created', 'record.archived'])
  })

  it('deletes a Person who names themselves as owner', async () => {
    const t = await team('self-owned')
    const records = service()
    const admin = await platformAdmin('self-owned-admin')
    // The service cannot make this, because a new record's id is not known
    // to its caller. A hand-made row or a later type could.
    await database.db.update(record).set({ ownerId: t.person.id }).where(eq(record.id, t.person.id))
    okValue(await records.archive(t.owner, t.workspace.slug, t.person.id, { expectedRevision: 1 }))

    expect(await records.hardDelete(admin, t.person.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })
    expect(await storedRow(t.person.id)).toBeUndefined()
  })

  it('deletes a Person who owns nothing', async () => {
    const t = await team('owner-free')
    const records = service()
    const admin = await platformAdmin('owner-free-admin')
    okValue(await records.archive(t.owner, t.workspace.slug, t.person.id, { expectedRevision: 1 }))

    expect(await records.hardDelete(admin, t.person.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })
    expect(await storedRow(t.person.id)).toBeUndefined()
  })

  it('reads the owner key refusing a delete as owner_in_use, and a write naming a missing owner as invalid_owner', async () => {
    const t = await team('owner-key')
    okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    const rejection = (query: PromiseLike<unknown>) =>
      Promise.resolve(query).then(
        () => null,
        (error: unknown) => error,
      )

    // Writes that skip the service's checks: the races the key covers.
    const deleteError = await rejection(database.db.delete(record).where(eq(record.id, t.person.id)))
    const writeError = await rejection(database.db.update(record).set({ ownerId: randomUUID() }).where(eq(record.ownerId, t.person.id)))

    expect(classifyRecordConstraint(deleteError, 'delete')).toBe('owner_in_use')
    expect(classifyRecordConstraint(writeError, 'write')).toBe('invalid_owner')
    expect(await storedRow(t.person.id)).toBeDefined()
  })
})

describe('an owner removed between the check and the write', () => {
  it('answers invalid_owner on create and on update, writing nothing', async () => {
    const t = await team('owner-race')
    const removeOwner = (id: string) => async () => {
      await database.db.delete(record).where(eq(record.id, id))
    }

    const created = await testRecordService(withStepBeforeTransaction(database.db, removeOwner(t.person.id))).create(
      t.editor,
      t.workspace.slug,
      testNote(t),
    )
    expect(created).toMatchObject({ kind: 'refused', refusal: 'invalid_owner' })
    expect(okValue(await service().list(t.viewer, t.workspace.slug, { type: 'test_note' })).records).toEqual([])

    const personIn = (title: string) =>
      service().create(t.owner, t.workspace.slug, { type: 'person', title, slug: `person-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Ops' } })
    const second = okValue(await personIn('Sam Example'))
    const third = okValue(await personIn('Kim Example'))
    const owned = okValue(await service().create(t.editor, t.workspace.slug, testNote(t, { ownerId: second.id })))

    const updated = await testRecordService(withStepBeforeTransaction(database.db, removeOwner(third.id))).update(
      t.editor,
      t.workspace.slug,
      owned.id,
      { expectedRevision: 1, changes: { ownerId: third.id } },
    )
    expect(updated).toMatchObject({ kind: 'refused', refusal: 'invalid_owner' })
    expect(await storedRow(owned.id)).toMatchObject({ ownerId: second.id, revision: 1 })
  })
})

describe('an archived Person as owner', () => {
  it('is refused as invalid_owner on create and on update', async () => {
    const t = await team('archived-owner')
    const records = service()
    const owned = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    const former = okValue(
      await records.create(t.owner, t.workspace.slug, {
        type: 'person',
        title: 'Former Example',
        slug: `former-${randomUUID()}`,
        status: 'former',
        body: '',
        fields: { role: 'x' },
      }),
    )
    okValue(await records.archive(t.owner, t.workspace.slug, former.id, { expectedRevision: 1 }))

    expect(refusalOf(await records.create(t.editor, t.workspace.slug, testNote(t, { slug: 'new', ownerId: former.id })))).toBe('invalid_owner')
    expect(refusalOf(await records.update(t.editor, t.workspace.slug, owned.id, { expectedRevision: 1, changes: { ownerId: former.id } }))).toBe(
      'invalid_owner',
    )
  })
})

describe('size limits', () => {
  it('refuses a body or fields over the limit, on create and on update', async () => {
    const t = await team('size')
    const records = service()
    const longBody = 'x'.repeat(RECORD_BODY_MAX_CHARACTERS + 1)
    const bigFields = { topic: 'x'.repeat(RECORD_FIELDS_MAX_BYTES) }

    const bodyCreate = await records.create(t.editor, t.workspace.slug, testNote(t, { body: longBody }))
    expect(bodyCreate).toMatchObject({ kind: 'refused', refusal: 'too_large', issues: [{ path: 'body' }] })
    const fieldsCreate = await records.create(t.editor, t.workspace.slug, testNote(t, { fields: bigFields }))
    expect(fieldsCreate).toMatchObject({ kind: 'refused', refusal: 'too_large', issues: [{ path: 'fields' }] })

    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { body: 'x'.repeat(RECORD_BODY_MAX_CHARACTERS) })))
    const bodyUpdate = await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: longBody } })
    expect(bodyUpdate).toMatchObject({ kind: 'refused', refusal: 'too_large', issues: [{ path: 'changes.body' }] })
    const fieldsUpdate = await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { fields: bigFields } })
    expect(fieldsUpdate).toMatchObject({ kind: 'refused', refusal: 'too_large', issues: [{ path: 'fields' }] })
    expect((await storedRow(created.id))?.revision).toBe(1)
  })
})

describe('a role lost between the scope check and the write', () => {
  function membershipOf(caller: AccountRecordCaller, workspaceId: string) {
    return and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, caller.actor.account.id))
  }

  it('answers forbidden for a caller demoted to viewer, and writes nothing', async () => {
    const t = await team('demoted')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    const demote = async () => {
      await database.db.update(workspaceMember).set({ role: 'viewer' }).where(membershipOf(t.editor, t.workspace.id))
    }

    const update = await testRecordService(withStepBeforeTransaction(database.db, demote)).update(t.editor, t.workspace.slug, created.id, {
      expectedRevision: 1,
      changes: { body: 'after demotion' },
    })
    expect(update).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
    expect(await storedRow(created.id)).toMatchObject({ revision: 1, body: created.body })
  })

  it('answers not_found for a caller removed from the workspace, and writes nothing', async () => {
    const t = await team('removed')
    const remove = async () => {
      await database.db.delete(workspaceMember).where(membershipOf(t.editor, t.workspace.id))
    }

    const create = await testRecordService(withStepBeforeTransaction(database.db, remove)).create(t.editor, t.workspace.slug, testNote(t))
    expect(create).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(okValue(await service().list(t.viewer, t.workspace.slug, { type: 'test_note' })).records).toEqual([])
  })

  it('makes a role change wait until a write that has checked the role commits', async () => {
    const t = await team('lock-held')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    const demotions: BlockedTransaction[] = []

    // Runs inside the update's transaction, after its membership check, before it commits.
    const demoteWhileWriteIsOpen = async () => {
      const demotion = await startTransactionOnOwnConnection(database.db, (tx) =>
        tx.update(workspaceMember).set({ role: 'viewer' }).where(membershipOf(t.editor, t.workspace.id)),
      )
      demotions.push(demotion)
      await waitUntilWaitingOnLock(database.db, demotion.pid)
      expect(demotion.finished()).toBe(false)
    }

    const outcome = await testRecordService(withTransactionSteps(database.db, { beforeCommit: demoteWhileWriteIsOpen })).update(
      t.editor,
      t.workspace.slug,
      created.id,
      { expectedRevision: 1, changes: { body: 'written before the demotion' } },
    )

    expect(outcome.kind).toBe('ok')
    expect(demotions).toHaveLength(1)
    await Promise.all(demotions.map((demotion) => demotion.done))
    expect(await storedRow(created.id)).toMatchObject({ revision: 2, body: 'written before the demotion' })
    // The demotion committed after the write, so the next write is refused.
    expect(refusalOf(await service().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, changes: { body: 'x' } }))).toBe(
      'forbidden',
    )
  })

  it('stops an archive and a restore the same way', async () => {
    const t = await team('demoted-move')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    const demoteEditor = async () => {
      await database.db.update(workspaceMember).set({ role: 'viewer' }).where(membershipOf(t.editor, t.workspace.id))
    }

    const archive = await testRecordService(withStepBeforeTransaction(database.db, demoteEditor)).archive(t.editor, t.workspace.slug, created.id, {
      expectedRevision: 1,
    })
    expect(archive).toMatchObject({ kind: 'refused', refusal: 'forbidden' })

    okValue(await service().archive(t.owner, t.workspace.slug, created.id, { expectedRevision: 1 }))
    const demoteOwner = async () => {
      await database.db.update(workspaceMember).set({ role: 'viewer' }).where(membershipOf(t.owner, t.workspace.id))
    }
    // The owner trigger keeps an owner, so a second owner takes over first.
    await database.db.update(workspaceMember).set({ role: 'owner' }).where(membershipOf(t.editor, t.workspace.id))
    const restore = await testRecordService(withStepBeforeTransaction(database.db, demoteOwner)).restore(t.owner, t.workspace.slug, created.id, {
      expectedRevision: 2,
    })
    expect(restore).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
    expect(await storedRow(created.id)).toMatchObject({ revision: 2 })
  })
})

describe('a platform admin removed during a hard delete', () => {
  it('answers not_found when the admin row goes between the first check and the delete, and deletes nothing', async () => {
    const t = await team('admin-removed')
    const admin = await platformAdmin('admin-removed-admin')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await service().archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    const removeAdmin = async () => {
      await database.db.delete(platformAdminTable).where(eq(platformAdminTable.accountId, admin.actor.account.id))
    }

    const outcome = await testRecordService(withStepBeforeTransaction(database.db, removeAdmin)).hardDelete(admin, created.id, {
      expectedRevision: 2,
    })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(await storedRow(created.id)).toMatchObject({ revision: 2 })
    expect((await auditEntriesAbout(database.db, created.id)).map((entry) => entry.action)).toEqual(['record.created', 'record.archived'])
  })
})

describe('a platform admin removed while a hard delete is open', () => {
  it('makes the removal wait until the hard delete commits', async () => {
    const t = await team('admin-lock-held')
    const admin = await platformAdmin('admin-lock-held-admin')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await service().archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    const removals: BlockedTransaction[] = []

    // Runs inside the delete's transaction, after its admin check, before it commits.
    const removeAdminWhileDeleteIsOpen = async () => {
      const removal = await startTransactionOnOwnConnection(database.db, (tx) =>
        tx.delete(platformAdminTable).where(eq(platformAdminTable.accountId, admin.actor.account.id)),
      )
      removals.push(removal)
      await waitUntilWaitingOnLock(database.db, removal.pid)
      expect(removal.finished()).toBe(false)
    }

    const outcome = await testRecordService(withTransactionSteps(database.db, { beforeCommit: removeAdminWhileDeleteIsOpen })).hardDelete(
      admin,
      created.id,
      { expectedRevision: 2 },
    )

    expect(outcome).toEqual({ kind: 'ok', value: null })
    expect(removals).toHaveLength(1)
    await Promise.all(removals.map((removal) => removal.done))
    expect(await storedRow(created.id)).toBeUndefined()
    expect(await database.db.select().from(platformAdminTable).where(eq(platformAdminTable.accountId, admin.actor.account.id))).toEqual([])
  })
})

describe('a hard delete racing a restore', () => {
  it('answers stale when a restore commits between the delete\'s checks and its delete', async () => {
    const t = await team('delete-race')
    const admin = await platformAdmin('delete-race-admin')
    const created = okValue(await service().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await service().archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))
    const restore = async () => {
      okValue(await service().restore(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))
    }

    const outcome = await testRecordService(withStepBeforeTransaction(database.db, restore)).hardDelete(admin, created.id, { expectedRevision: 2 })

    expect(outcome).toEqual({ kind: 'stale', revision: 3 })
    expect(await storedRow(created.id)).toMatchObject({ revision: 3, archivedAt: null })
  })

  it('lets exactly one of a delete and a restore at the same revision through', async () => {
    const t = await team('delete-race-concurrent')
    const records = service()
    const admin = await platformAdmin('delete-race-concurrent-admin')
    const created = okValue(await records.create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records.archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))

    const [deleted, restored] = await Promise.all([
      records.hardDelete(admin, created.id, { expectedRevision: 2 }),
      records.restore(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }),
    ])

    expect([deleted.kind, restored.kind].filter((kind) => kind === 'ok')).toHaveLength(1)
    // The delete loses as stale. The restore loses as not_found, because the record is gone.
    expect(deleted.kind === 'ok' ? restored : deleted).toMatchObject(deleted.kind === 'ok' ? { refusal: 'not_found' } : { kind: 'stale', revision: 3 })
  })
})
