import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { tagRefusalOf } from '../services/records.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService } from '../testing/records.ts'
import { findPostgresError } from './workspaceConstraints.ts'
import { recordTag, tag } from './schema/index.ts'
import { classifyTagConstraint } from './tagConstraints.ts'

/** The database rules on the tag tables, and what each violation means to a caller (ADR-0009). */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** A Postgres error as postgres.js raises it, with only the fields the classifier reads. */
function postgresError(code: string, constraint: string | undefined): Error {
  const error = new postgres.PostgresError('test: constraint violated')

  return Object.assign(error, { code, constraint_name: constraint })
}

describe('classifyTagConstraint', () => {
  it('reads the tag key as tag_in_use on a delete, and as tag_invalid on a record write', () => {
    const tagKey = postgresError('23503', 'record_tag_tag_fk')

    expect(classifyTagConstraint(tagKey, 'tag')).toBe('tag_in_use')
    expect(classifyTagConstraint(tagKey, 'record')).toBe('tag_invalid')
    // The restrict code means the same.
    expect(classifyTagConstraint(postgresError('23001', 'record_tag_tag_fk'), 'tag')).toBe('tag_in_use')
  })

  it('reads a name clash as tag_name_taken on a tag write only', () => {
    const clash = postgresError('23505', 'tag_workspace_id_name_unique')

    expect(classifyTagConstraint(clash, 'tag')).toBe('tag_name_taken')
    expect(classifyTagConstraint(clash, 'record')).toBeNull()
  })

  it('finds the Postgres error under a wrapping error', () => {
    expect(classifyTagConstraint(new Error('query failed', { cause: postgresError('23505', 'tag_workspace_id_name_unique') }), 'tag')).toBe('tag_name_taken')
  })

  it('leaves anything else to be rethrown: another constraint, another code, or not a Postgres error', () => {
    expect(classifyTagConstraint(postgresError('23503', 'record_link_source_fk'), 'tag')).toBeNull()
    expect(classifyTagConstraint(postgresError('23514', 'tag_name_check'), 'tag')).toBeNull()
    expect(classifyTagConstraint(postgresError('23503', undefined), 'record')).toBeNull()
    expect(classifyTagConstraint(new Error('not from Postgres'), 'tag')).toBeNull()
  })
})

describe('tagRefusalOf, for record writes', () => {
  it('turns the tag key into tag_invalid, and leaves every other error to be rethrown', () => {
    expect(tagRefusalOf(postgresError('23503', 'record_tag_tag_fk'))).toBe('tag_invalid')
    expect(tagRefusalOf(postgresError('23505', 'tag_workspace_id_name_unique'))).toBeNull()
    expect(tagRefusalOf(postgresError('23503', 'record_owner_id_record_id_fk'))).toBeNull()
    expect(tagRefusalOf(new Error('not from Postgres'))).toBeNull()
  })
})

/** The Postgres error a write raised. A write that succeeds fails the test. */
async function errorOf(write: () => Promise<unknown>): Promise<{ readonly code: string; readonly constraint: string | undefined }> {
  try {
    await write()
  } catch (error: unknown) {
    const found = findPostgresError(error)

    if (found === null) {
      throw error
    }

    return { code: found.code, constraint: found.constraint_name }
  }

  throw new Error('The write succeeded, but the test expected the database to refuse it')
}

async function insertTag(workspaceId: string, name: string): Promise<string> {
  const id = randomUUID()
  await database.db.insert(tag).values({ id, workspaceId, name })
  return id
}

describe('the database rules on tags', () => {
  it('refuses a record_tag row joining a record to another workspace’s tag', async () => {
    const t = await createRecordTeam(database.db, 'tagdb-cross')
    const other = await createRecordTeam(database.db, 'tagdb-cross-b')
    const theirs = await insertTag(other.workspace.id, 'HQ')
    const note = okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t)))

    // Either workspace id breaks one of the two composite keys.
    expect(await errorOf(() => database.db.insert(recordTag).values({ recordId: note.id, tagId: theirs, workspaceId: t.workspace.id }))).toEqual({
      code: '23503',
      constraint: 'record_tag_tag_fk',
    })
    expect(await errorOf(() => database.db.insert(recordTag).values({ recordId: note.id, tagId: theirs, workspaceId: other.workspace.id }))).toEqual({
      code: '23503',
      constraint: 'record_tag_record_fk',
    })
  })

  it('refuses deleting a tag a record carries', async () => {
    const t = await createRecordTeam(database.db, 'tagdb-in-use')
    const hq = await insertTag(t.workspace.id, 'HQ')
    okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq] })))

    const refused = await errorOf(() => database.db.delete(tag).where(eq(tag.id, hq)))

    expect(refused.constraint).toBe('record_tag_tag_fk')
    expect(['23503', '23001']).toContain(refused.code)
    expect(classifyTagConstraint(Object.assign(new postgres.PostgresError('x'), { code: refused.code, constraint_name: refused.constraint }), 'tag')).toBe('tag_in_use')
  })

  it('refuses a name with spaces at either end, a blank one, and a case-insensitive duplicate', async () => {
    const t = await createRecordTeam(database.db, 'tagdb-names')
    await insertTag(t.workspace.id, 'HQ')

    expect(await errorOf(() => insertTag(t.workspace.id, ' HQ'))).toEqual({ code: '23514', constraint: 'tag_name_check' })
    expect(await errorOf(() => insertTag(t.workspace.id, ''))).toEqual({ code: '23514', constraint: 'tag_name_check' })
    expect(await errorOf(() => insertTag(t.workspace.id, 'x'.repeat(81)))).toEqual({ code: '23514', constraint: 'tag_name_check' })
    expect(await errorOf(() => insertTag(t.workspace.id, 'hq'))).toEqual({ code: '23505', constraint: 'tag_workspace_id_name_unique' })
  })

  it('removes a record’s record_tag rows when the record is hard-deleted, and keeps the tag', async () => {
    const t = await createRecordTeam(database.db, 'tagdb-cascade')
    const hq = await insertTag(t.workspace.id, 'HQ')
    const records = testRecordService(database.db)
    const admin = await recordCaller(database.db, 'tagdb-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq] })))
    const archived = okValue(await records.archive(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision }))

    expect(await records.hardDelete(admin, note.id, { expectedRevision: archived.revision })).toEqual({ kind: 'ok', value: null })

    expect(await database.db.select().from(recordTag).where(eq(recordTag.recordId, note.id))).toEqual([])
    expect(await database.db.select({ id: tag.id }).from(tag).where(eq(tag.id, hq))).toEqual([{ id: hq }])
  })
})
