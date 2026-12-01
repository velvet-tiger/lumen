import { eq } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Caller } from '../actor.ts'
import { idempotencyKey } from '../db/schema/index.ts'
import { IDEMPOTENCY_KEY_LIFETIME_MS } from '../services/idempotency.ts'
import { createRecordService } from '../services/records.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, testNote, testRecordTypes } from '../testing/records.ts'
import { IDEMPOTENCY_KEY_PURGE_JOB, idempotencyKeyPurgeJob, purgeExpiredIdempotencyKeys } from './idempotencyKeyPurge.ts'
import { registerJob, startJobQueue } from './queue.ts'

/** The job that deletes idempotency keys that no longer count (VEL-545, ADR-0018). */

let database: TestDatabase
let boss: PgBoss

beforeAll(async () => {
  database = await connectTestDatabase()
  boss = await startJobQueue({ databaseUrl: database.url, logger: silentLogger, maintenance: false })
})

afterAll(async () => {
  await boss.stop({ graceful: false, close: true })
  await database.close()
})

describe('purging idempotency keys', () => {
  it('deletes keys older than 24 hours and keeps newer ones, and runs again safely', async () => {
    const t = await createRecordTeam(database.db, 'idem-purge')
    const created = okValue(await testApiKeyService(database.db).createMine(t.editor, { name: 'Purge key', role: 'editor' }))
    const agent: Caller = { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: t.editor.actor.account.id, role: 'editor' } }, surface: 'mcp' }
    const now = new Date()
    const provenance = { summary: 'Add a note', sources: ['VEL-545'] }
    const at = (time: Date) => createRecordService({ db: database.db, registry: testRecordTypes, logger: silentLogger, now: () => time })

    okValue(await at(new Date(now.getTime() - IDEMPOTENCY_KEY_LIFETIME_MS - 60_000)).createIdempotent(agent, t.workspace.slug, testNote(t, { title: 'Old', ...provenance }), { idempotencyKey: 'old' }))
    okValue(await at(new Date(now.getTime() - 60_000)).createIdempotent(agent, t.workspace.slug, testNote(t, { title: 'New', ...provenance }), { idempotencyKey: 'new' }))
    const keysOfAgent = async () => (await database.db.select().from(idempotencyKey).where(eq(idempotencyKey.credentialId, created.key.id))).map((row) => row.key)

    expect((await keysOfAgent()).sort()).toEqual(['new', 'old'])

    // Other tests' keys may also be old, so only this key's rows are checked.
    expect(await purgeExpiredIdempotencyKeys({ db: database.db, logger: silentLogger, now: () => now })).toBeGreaterThanOrEqual(1)
    expect(await keysOfAgent()).toEqual(['new'])
    await purgeExpiredIdempotencyKeys({ db: database.db, logger: silentLogger, now: () => now })
    expect(await keysOfAgent()).toEqual(['new'])
  })

  it('is scheduled when the worker registers it', async () => {
    await registerJob(boss, idempotencyKeyPurgeJob({ db: database.db, logger: silentLogger, now: () => new Date() }), { pollingIntervalSeconds: 0.5 })

    expect((await boss.getSchedules(IDEMPOTENCY_KEY_PURGE_JOB)).map((schedule) => [schedule.name, schedule.cron])).toEqual([[IDEMPOTENCY_KEY_PURGE_JOB, '17 * * * *']])
  })
})
