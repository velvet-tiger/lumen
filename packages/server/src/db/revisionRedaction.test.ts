import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { DatabaseTransaction } from './connection.ts'
import { recordRevision } from './schema/index.ts'
import { findPostgresError } from './workspaceConstraints.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordTeam, okValue, testNote, testRecordService } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'

/**
 * The database rules for removing one revision's content (VEL-578, ADR-0021,
 * migration 0029). Revisions stay as written, except through
 * `redact_record_revision`, which clears the content and nothing else. These
 * tests go straight to the table, past the service, to prove the trigger
 * refuses every other change.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const records = () => testRecordService(database.db)

const SECRET_BODY = 'Patient Jane Citizen, DOB 1980-01-02'

/** A record with two revisions. Revision 1 holds the secret. */
async function recordWithSecret(label: string): Promise<{ readonly team: RecordTeam; readonly recordId: string }> {
  const team = await createRecordTeam(database.db, label)
  const created = okValue(await records().create(team.editor, team.workspace.slug, testNote(team, { body: SECRET_BODY, summary: 'Pasted in' })))

  okValue(await records().update(team.editor, team.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'Removed from the record' } }))

  return { team, recordId: created.id }
}

async function revisionRows(recordId: string) {
  return database.db.select().from(recordRevision).where(eq(recordRevision.recordId, recordId)).orderBy(asc(recordRevision.revision))
}

/** The Postgres error a statement raises. Drizzle wraps it, so the message the test matches is the database's own. */
async function postgresErrorOf(statement: Promise<unknown>): Promise<{ readonly message: string; readonly constraint: string | undefined }> {
  try {
    await statement
  } catch (error) {
    const found = findPostgresError(error)

    if (found === null) {
      throw error
    }

    return { message: found.message, constraint: found.constraint_name }
  }

  throw new Error('The statement ran, but a refusal was expected')
}

/** Runs `statement` in its own transaction, after setting the redaction key to `key`, and returns the refusal, or null when it commits. */
async function underKey(key: string, statement: (tx: DatabaseTransaction) => Promise<unknown>): Promise<string | null> {
  try {
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lumen.revision_redaction', ${key}, true)`)
      await statement(tx)
    })
    return null
  } catch (error) {
    const found = findPostgresError(error)

    if (found === null) {
      throw error
    }

    return found.constraint_name ?? found.message
  }
}

describe('a revision as written (ADR-0013, migration 0015)', () => {
  it('refuses a plain UPDATE, a DELETE while the record exists, and a TRUNCATE', async () => {
    const { recordId } = await recordWithSecret('rev-plain')

    const update = await underKey('', (tx) =>
      tx.update(recordRevision).set({ body: 'changed' }).where(and(eq(recordRevision.recordId, recordId), eq(recordRevision.revision, 1))),
    )
    const remove = await underKey('', (tx) => tx.delete(recordRevision).where(eq(recordRevision.recordId, recordId)))

    expect(update).toBe('record_revision_kept')
    expect(remove).toBe('record_revision_kept')
    expect((await postgresErrorOf(database.db.execute(sql`truncate record_revision`))).message).toMatch(/revisions cannot be changed/u)
    expect((await revisionRows(recordId))[0]?.body).toBe(SECRET_BODY)
  })

  it('refuses an UPDATE made under the key of another revision', async () => {
    const { recordId } = await recordWithSecret('rev-other-key')

    const refusal = await underKey(`${recordId}:2`, (tx) =>
      tx.update(recordRevision).set({ body: 'changed' }).where(and(eq(recordRevision.recordId, recordId), eq(recordRevision.revision, 1))),
    )

    expect(refusal).toBe('record_revision_kept')
    expect((await revisionRows(recordId))[0]?.body).toBe(SECRET_BODY)
  })
})

describe('removing a revision’s content (ADR-0021, migration 0029)', () => {
  it('clears the content of one revision, keeps its metadata, and leaves the other revisions alone', async () => {
    const { team, recordId } = await recordWithSecret('rev-clear')
    const before = (await revisionRows(recordId))[0]
    const at = new Date('2026-12-05T10:00:00Z')

    await database.db.execute(
      sql`select public.redact_record_revision(${recordId}, ${team.workspace.id}, 1, ${team.owner.actor.account.id}, ${at.toISOString()}::timestamptz)`,
    )

    const [after, latest] = await revisionRows(recordId)

    expect(after).toMatchObject({
      title: 'Removed',
      slug: 'removed',
      body: '',
      fields: {},
      summary: null,
      sources: [],
      redactedAt: at,
      redactedByAccountId: team.owner.actor.account.id,
    })
    expect(after).toMatchObject({
      revision: before?.revision,
      status: before?.status,
      ownerId: before?.ownerId,
      tags: before?.tags,
      externalRefs: before?.externalRefs,
      classification: before?.classification,
      reviewBy: before?.reviewBy,
      archived: before?.archived,
      actorKind: before?.actorKind,
      actorAccountId: before?.actorAccountId,
      surface: before?.surface,
      createdAt: before?.createdAt,
    })
    expect(latest?.body).toBe('Removed from the record')
    expect(latest?.redactedAt).toBeNull()
  })

  it('refuses a second removal of the same revision', async () => {
    const { team, recordId } = await recordWithSecret('rev-twice')
    const removeOnce = () =>
      database.db.execute(
        sql`select public.redact_record_revision(${recordId}, ${team.workspace.id}, 1, ${team.owner.actor.account.id}, now())`,
      )

    await removeOnce()
    expect((await postgresErrorOf(removeOnce())).message).toMatch(/revisions cannot be changed/u)
  })

  it('refuses a change to any other column, even under the right key', async () => {
    const { recordId } = await recordWithSecret('rev-locked')
    const key = `${recordId}:1`

    // `externalRefs` joined the held columns in migration 0034 (VEL-557).
    const changes = [
      { status: 'published' },
      { ownerId: null },
      { archived: true },
      { surface: 'ui' as const },
      { revision: 9 },
      { externalRefs: [{ provider: 'kelpie', objectType: 'company', externalId: 'com_1', displayName: 'Added later' }] },
    ]

    for (const change of changes) {
      const refusal = await underKey(key, (tx) =>
        tx.update(recordRevision).set({ ...change, redactedAt: new Date(), redactedByAccountId: 'someone' }).where(eq(recordRevision.recordId, recordId)),
      )

      expect(refusal, JSON.stringify(change)).toBe('record_revision_kept')
    }
    expect((await revisionRows(recordId))[0]?.body).toBe(SECRET_BODY)
  })

  it('refuses a removal in a workspace that does not hold the revision', async () => {
    const { team, recordId } = await recordWithSecret('rev-wrong-workspace')
    const other = await createRecordTeam(database.db, 'rev-wrong-workspace-other')

    const refusal = await postgresErrorOf(
      database.db.execute(
        sql`select public.redact_record_revision(${recordId}, ${other.workspace.id}, 1, ${team.owner.actor.account.id}, now())`,
      ),
    )
    expect(refusal.message).toMatch(/is not in workspace/u)
    expect((await revisionRows(recordId))[0]?.body).toBe(SECRET_BODY)
  })

  it('refuses a redaction that names a missing account, so no revision is left half-removed', async () => {
    const { team, recordId } = await recordWithSecret('rev-no-account')

    const refusal = await postgresErrorOf(database.db.execute(sql`select public.redact_record_revision(${recordId}, ${team.workspace.id}, 1, null, now())`))
    expect(refusal.constraint).toBe('record_revision_redacted_check')
    expect((await revisionRows(recordId))[0]?.redactedAt).toBeNull()
    expect((await revisionRows(recordId))[0]?.body).toBe(SECRET_BODY)
  })
})
