import { randomUUID } from 'node:crypto'

import { inArray } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { oauthClient, oauthConnection } from '../db/schema/index.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { recordCaller } from '../testing/records.ts'
import { OAUTH_CLIENT_PURGE_JOB, oauthClientPurgeJob, purgeUnusedOAuthClients, UNUSED_OAUTH_CLIENT_LIFETIME_MS } from './oauthClientPurge.ts'
import { registerJob, startJobQueue } from './queue.ts'

/** The job that deletes OAuth clients nobody approved (LIT-44, ADR-0019). */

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

async function client(label: string, createdAt: Date): Promise<string> {
  const clientId = `${label}-${randomUUID()}`
  await database.db.insert(oauthClient).values({ id: clientId, clientId, redirectUris: ['http://127.0.0.1:1/cb'], createdAt, updatedAt: createdAt })

  return clientId
}

describe('purging unused OAuth clients', () => {
  it('deletes clients older than 30 days that nobody approved, keeps the rest, and runs again safely', async () => {
    const now = new Date()
    const old = new Date(now.getTime() - UNUSED_OAUTH_CLIENT_LIFETIME_MS - 60_000)
    const oldUnused = await client('old-unused', old)
    const newUnused = await client('new-unused', new Date(now.getTime() - 60_000))
    const oldRevoked = await client('old-revoked', old)
    const person = await recordCaller(database.db, 'purge-person')
    // Revoked, but still a connection: its history stays.
    await database.db.insert(oauthConnection).values({ id: randomUUID(), accountId: person.actor.account.id, clientId: oldRevoked, access: 'read', createdAt: old, revokedAt: old })
    const remaining = async () =>
      (await database.db.select({ clientId: oauthClient.clientId }).from(oauthClient).where(inArray(oauthClient.clientId, [oldUnused, newUnused, oldRevoked]))).map((row) => row.clientId).sort()

    expect(await purgeUnusedOAuthClients({ db: database.db, logger: silentLogger, now: () => now })).toBeGreaterThanOrEqual(1)
    expect(await remaining()).toEqual([newUnused, oldRevoked].sort())
    await purgeUnusedOAuthClients({ db: database.db, logger: silentLogger, now: () => now })
    expect(await remaining()).toEqual([newUnused, oldRevoked].sort())
  })

  it('is scheduled when the worker registers it', async () => {
    await registerJob(boss, oauthClientPurgeJob({ db: database.db, logger: silentLogger, now: () => new Date() }), { pollingIntervalSeconds: 0.5 })

    expect((await boss.getSchedules(OAUTH_CLIENT_PURGE_JOB)).map((schedule) => [schedule.name, schedule.cron])).toEqual([[OAUTH_CLIENT_PURGE_JOB, '41 3 * * *']])
  })
})
