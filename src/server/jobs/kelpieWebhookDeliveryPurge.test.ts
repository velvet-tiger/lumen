import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { insertKelpieWebhookDelivery } from '../db/kelpieWebhookDeliveryWrites.ts'
import { kelpieWebhookDelivery } from '../db/schema/index.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import { KELPIE_WEBHOOK_DELIVERY_PURGE_JOB, KELPIE_WEBHOOK_DELIVERY_RETENTION_MS, kelpieWebhookDeliveryPurgeJob, purgeOldKelpieWebhookDeliveries } from './kelpieWebhookDeliveryPurge.ts'
import { registerJob, startJobQueue } from './queue.ts'

/** The job that deletes the record of old Kelpie webhook deliveries (VEL-562, ADR-0028). */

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

describe('purging Kelpie webhook deliveries', () => {
  it('deletes rows older than an hour, keeps newer ones, and runs again safely', async () => {
    const workspace = await createTestWorkspace(database.db, 'hook-purge')
    const now = new Date()
    const old = `evt_${randomUUID()}`
    const recent = `evt_${randomUUID()}`

    await database.db.transaction(async (tx) => {
      await insertKelpieWebhookDelivery(tx, { workspaceId: workspace.id, deliveryId: old, receivedAt: new Date(now.getTime() - KELPIE_WEBHOOK_DELIVERY_RETENTION_MS - 60_000) })
      await insertKelpieWebhookDelivery(tx, { workspaceId: workspace.id, deliveryId: recent, receivedAt: new Date(now.getTime() - 60_000) })
    })
    const idsOfWorkspace = async () =>
      (await database.db.select().from(kelpieWebhookDelivery).where(eq(kelpieWebhookDelivery.workspaceId, workspace.id))).map((row) => row.deliveryId)

    // Other tests' rows may also be old, so only this workspace's rows are checked.
    expect(await purgeOldKelpieWebhookDeliveries({ db: database.db, logger: silentLogger, now: () => now })).toBeGreaterThanOrEqual(1)
    expect(await idsOfWorkspace()).toEqual([recent])
    await purgeOldKelpieWebhookDeliveries({ db: database.db, logger: silentLogger, now: () => now })
    expect(await idsOfWorkspace()).toEqual([recent])
  })

  it('records a repeat delivery once', async () => {
    const workspace = await createTestWorkspace(database.db, 'hook-purge-repeat')
    const id = `evt_${randomUUID()}`
    const insert = () => database.db.transaction((tx) => insertKelpieWebhookDelivery(tx, { workspaceId: workspace.id, deliveryId: id, receivedAt: new Date() }))

    expect(await insert()).toBe(true)
    expect(await insert()).toBe(false)
  })

  it('is scheduled hourly when the worker registers it', async () => {
    await registerJob(boss, kelpieWebhookDeliveryPurgeJob({ db: database.db, logger: silentLogger, now: () => new Date() }), { pollingIntervalSeconds: 0.5 })

    expect((await boss.getSchedules(KELPIE_WEBHOOK_DELIVERY_PURGE_JOB)).map((schedule) => [schedule.name, schedule.cron])).toEqual([[KELPIE_WEBHOOK_DELIVERY_PURGE_JOB, '47 * * * *']])
  })
})
