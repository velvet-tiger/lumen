import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { recordTag, tag } from '../db/schema/index.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testLinkService, testNote, testRecordService, testRecordTypes, withStepBeforeTransaction } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership } from '../testing/workspaces.ts'
import { RECORD_TAGS_MAX } from './records.ts'
import type { RecordOutcome, RecordView, RecordWriteOutcome } from './records.ts'
import { createTagService } from './tags.ts'
import type { TagOutcome, TagView } from './tags.ts'

/** Tags on records (VEL-529, ADR-0009): part of the envelope, so they change through create and update. */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const records = () => testRecordService(database.db)
const tags = () => createTagService({ db: database.db, registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

function tagValue<Value>(outcome: TagOutcome<Value>): Value {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

function refusalOf(outcome: RecordOutcome<unknown> | RecordWriteOutcome<unknown>): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.kind === 'refused' ? outcome.refusal : undefined
}

async function newTag(team: RecordTeam, name: string): Promise<TagView> {
  return tagValue(await tags().create(team.editor, team.workspace.slug, { name }))
}

function names(view: RecordView): readonly string[] {
  return view.tags.map((onRecord) => onRecord.name)
}

describe('tags on records', () => {
  it('sets tags on create, shows them by name ignoring case, and keeps them on read and list', async () => {
    const t = await createRecordTeam(database.db, 'rtags-create')
    const library = await newTag(t, 'library')
    const hq = await newTag(t, 'HQ')

    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [library.id, hq.id] })))

    expect(created.tags).toEqual([
      { id: hq.id, name: 'HQ', archived: false },
      { id: library.id, name: 'library', archived: false },
    ])
    expect(okValue(await records().get(t.viewer, t.workspace.slug, created.id)).tags).toEqual(created.tags)

    const page = okValue(await records().list(t.viewer, t.workspace.slug, { type: 'test_note' }))
    expect(page.records.find((record) => record.id === created.id)?.tags).toEqual(created.tags)

    const untagged = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'No tags' })))
    expect(untagged.tags).toEqual([])
  })

  it('changes tags through update, as a revision with a record.updated entry', async () => {
    const t = await createRecordTeam(database.db, 'rtags-update')
    const inventory = await newTag(t, 'Inventory')
    const fleet = await newTag(t, 'Fleet')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [inventory.id] })))

    const updated = okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { tagIds: [fleet.id] } }))

    expect(updated.revision).toBe(created.revision + 1)
    expect(names(updated)).toEqual(['Fleet'])

    const entries = await auditEntriesAbout(database.db, created.id)
    expect(entries.map((entry) => entry.action)).toEqual(['record.created', 'record.updated'])
    // The entry says nothing about which tags: the record's type and revision only.
    expect(entries.at(-1)?.details).toEqual({ type: 'test_note', revision: updated.revision })

    // A change that leaves tags out keeps them.
    const retitled = okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: updated.revision, changes: { title: 'Renamed' } }))
    expect(names(retitled)).toEqual(['Fleet'])
  })

  it('answers stale for a change of tags on an old revision, and changes nothing', async () => {
    const t = await createRecordTeam(database.db, 'rtags-stale')
    const hq = await newTag(t, 'HQ')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { title: 'Moved on' } }))

    const outcome = await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { tagIds: [hq.id] } })

    expect(outcome).toMatchObject({ kind: 'stale', current: { title: 'Moved on', tags: [] } })
    expect(await database.db.select().from(recordTag).where(eq(recordTag.recordId, created.id))).toEqual([])
  })

  it('refuses adding an archived tag, but keeps one the record already has', async () => {
    const t = await createRecordTeam(database.db, 'rtags-archived')
    const hq = await newTag(t, 'HQ')
    const old = await newTag(t, 'Old area')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [old.id] })))
    tagValue(await tags().archive(t.editor, t.workspace.slug, old.id))

    const read = okValue(await records().get(t.viewer, t.workspace.slug, created.id))
    expect(read.tags).toEqual([{ id: old.id, name: 'Old area', archived: true }])

    // Kept alongside a new tag: allowed.
    const kept = okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: read.revision, changes: { tagIds: [old.id, hq.id] } }))
    expect(names(kept)).toEqual(['HQ', 'Old area'])

    // Once taken off, it cannot go back on while archived.
    const removed = okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: kept.revision, changes: { tagIds: [hq.id] } }))
    expect(refusalOf(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: removed.revision, changes: { tagIds: [hq.id, old.id] } }))).toBe(
      'tag_invalid',
    )
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Another', tagIds: [old.id] })))).toBe('tag_invalid')
  })

  it('refuses a tag from another workspace, or one that does not exist', async () => {
    const t = await createRecordTeam(database.db, 'rtags-other')
    const other = await createRecordTeam(database.db, 'rtags-other-b')
    const theirs = await newTag(other, 'HQ')
    // The caller can reach both workspaces: the tag must still be the record's own workspace's.
    const both = await recordCaller(database.db, 'rtags-both')
    await addMembership(database.db, t.workspace.id, both.actor.account.id, 'editor')
    await addMembership(database.db, other.workspace.id, both.actor.account.id, 'editor')

    expect(refusalOf(await records().create(both, t.workspace.slug, testNote(t, { tagIds: [theirs.id] })))).toBe('tag_invalid')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: ['no-such-tag'] })))).toBe('tag_invalid')

    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    expect(refusalOf(await records().update(both, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { tagIds: [theirs.id] } }))).toBe(
      'tag_invalid',
    )
  })

  it(`refuses more than ${RECORD_TAGS_MAX} tags, and a tag named twice`, async () => {
    const t = await createRecordTeam(database.db, 'rtags-limits')
    const hq = await newTag(t, 'HQ')
    const many = Array.from({ length: RECORD_TAGS_MAX + 1 }, (_, index) => `tag-${index}`)

    expect(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: many }))).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_input',
      issues: [{ path: 'tagIds' }],
    })
    expect(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id, hq.id] }))).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_input',
      issues: [{ path: 'tagIds', message: 'Name each tag once' }],
    })
  })

  it('refuses a tag archived between the first check and the write', async () => {
    const t = await createRecordTeam(database.db, 'rtags-race')
    const hq = await newTag(t, 'HQ')
    const archiveIt = async () => {
      tagValue(await tags().archive(t.editor, t.workspace.slug, hq.id))
    }
    const raced = testRecordService(withStepBeforeTransaction(database.db, archiveIt))

    expect(refusalOf(await raced.create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))).toBe('tag_invalid')
  })

  it('refuses a tag deleted between the first check and the write', async () => {
    const t = await createRecordTeam(database.db, 'rtags-race-delete')
    const hq = await newTag(t, 'HQ')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    const deleteIt = async () => {
      tagValue(await tags().remove(t.editor, t.workspace.slug, hq.id))
    }
    const raced = testRecordService(withStepBeforeTransaction(database.db, deleteIt))

    expect(refusalOf(await raced.update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { tagIds: [hq.id] } }))).toBe('tag_invalid')
    expect(okValue(await records().get(t.viewer, t.workspace.slug, created.id)).revision).toBe(created.revision)
  })

  it('filters a list by one tag, and finds nothing for a tag the workspace does not have', async () => {
    const t = await createRecordTeam(database.db, 'rtags-filter')
    const other = await createRecordTeam(database.db, 'rtags-filter-b')
    const hq = await newTag(t, 'HQ')
    const inventory = await newTag(t, 'Inventory')
    const theirs = await newTag(other, 'HQ')
    const tagged = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Tagged', tagIds: [hq.id, inventory.id] })))
    okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Only Inventory', tagIds: [inventory.id] })))
    okValue(await records().create(other.editor, other.workspace.slug, testNote(other, { title: 'Theirs', tagIds: [theirs.id] })))

    const page = okValue(await records().list(t.viewer, t.workspace.slug, { tag: hq.id }))
    expect(page.records.map((record) => record.id)).toEqual([tagged.id])
    expect(okValue(await records().list(t.viewer, t.workspace.slug, { tag: inventory.id })).records).toHaveLength(2)

    // Like an unknown owner: an empty page, so a list never says whether another workspace has the tag.
    expect(okValue(await records().list(t.viewer, t.workspace.slug, { tag: theirs.id })).records).toEqual([])
    expect(okValue(await records().list(t.viewer, t.workspace.slug, { tag: 'no-such-tag' })).records).toEqual([])
  })

  it('filters a list by a tag’s name, ignoring case, archived tags too, and refuses a name the workspace has no tag for (VEL-544)', async () => {
    const t = await createRecordTeam(database.db, 'rtags-name')
    const other = await createRecordTeam(database.db, 'rtags-name-b')
    const hq = await newTag(t, 'Human resources')
    const old = await newTag(t, 'Old area')
    await newTag(other, 'Fleet')
    const tagged = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Tagged', tagIds: [hq.id, old.id] })))
    okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Untagged' })))
    tagValue(await tags().archive(t.editor, t.workspace.slug, old.id))
    const ids = async (tagName: string) => okValue(await records().list(t.viewer, t.workspace.slug, { tagName })).records.map((record) => record.id)

    expect(await ids('human RESOURCES')).toEqual([tagged.id])
    // Normalised as names are stored: spaces at the ends and runs of spaces do not matter.
    expect(await ids('  Human   resources ')).toEqual([tagged.id])
    expect(await ids('old area')).toEqual([tagged.id])

    // Another workspace's tag is not this workspace's, so it is refused like a made-up name.
    const fleet = await records().list(t.viewer, t.workspace.slug, { tagName: 'Fleet' })
    expect(fleet).toMatchObject({ kind: 'refused', refusal: 'tag_invalid', issues: [{ path: 'tagName', message: 'No tag named "Fleet" in this workspace' }] })
    expect(refusalOf(await records().list(t.viewer, t.workspace.slug, { tagName: 'Made up' }))).toBe('tag_invalid')
    expect(refusalOf(await records().list(t.viewer, t.workspace.slug, { tagName: 'a​b' }))).toBe('invalid_input')
    expect(refusalOf(await records().list(t.viewer, t.workspace.slug, { tagName: '   ' }))).toBe('invalid_input')
    expect(refusalOf(await records().list(t.viewer, t.workspace.slug, { tag: hq.id, tagName: 'Human resources' }))).toBe('invalid_input')
  })

  it('keeps tags off link far ends, owner candidates and a Person’s owned records', async () => {
    const t = await createRecordTeam(database.db, 'rtags-leak')
    const hq = await newTag(t, 'Hidden area')
    const note = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))
    const second = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Second' })))
    okValue(await testLinkService(database.db).create(t.editor, t.workspace.slug, second.id, { targetId: note.id, kind: 'relates_to' }))

    const linked = okValue(await testLinkService(database.db).listForRecord(t.viewer, t.workspace.slug, second.id))
    // The viewer reads tags here, so a tag left in these views would show. Owners are Persons in this workspace (ADR-0031).
    const candidates = okValue(await records().listOwnerCandidates(t.viewer, t.workspace.slug))
    const page = okValue(await records().getPerson(t.viewer, t.person.id))

    for (const shown of [linked, candidates, page.owned]) {
      expect(JSON.stringify(shown)).not.toContain('Hidden area')
    }
  })

  it('takes a record’s tags off when a platform admin deletes it, and leaves the tag', async () => {
    const t = await createRecordTeam(database.db, 'rtags-delete')
    const hq = await newTag(t, 'HQ')
    const admin = await recordCaller(database.db, 'rtags-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const note = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))
    const archived = okValue(await records().archive(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision }))

    expect(await records().hardDelete(admin, note.id, { expectedRevision: archived.revision })).toEqual({ kind: 'ok', value: null })

    expect(await database.db.select().from(recordTag).where(eq(recordTag.recordId, note.id))).toEqual([])
    expect(await database.db.select({ id: tag.id }).from(tag).where(eq(tag.id, hq.id))).toEqual([{ id: hq.id }])
  })
})
