import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../db/migrations.ts'
import { silentLogger } from '../testing/logger.ts'
import { createScratchDatabase } from '../testing/scratchDatabase.ts'
import type { ScratchDatabase } from '../testing/scratchDatabase.ts'
import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import { jobDefinitions, registerJobs } from './definitions.ts'
import type { JobDependencies } from './definitions.ts'
import { startJobQueue } from './queue.ts'

/**
 * Which jobs the worker runs, with Kelpie and without it (VEL-763). It has a
 * database of its own, because it counts every schedule pg-boss holds.
 */

let scratch: ScratchDatabase
let boss: PgBoss

beforeAll(async () => {
  scratch = await createScratchDatabase('jobs')
  await runMigrations(scratch.url, null, silentLogger)
  boss = await startJobQueue({ databaseUrl: scratch.url, logger: silentLogger, maintenance: false })
})

afterAll(async () => {
  await boss.stop({ graceful: false, close: true })
  await scratch.drop()
})

const CORE_JOBS = ['idempotency.purge', 'oauth.client_purge', 'oauth.refresh_replay_purge', 'attachment.orphan_sweep']
const KELPIE_JOBS = ['kelpie.webhook_refresh', 'kelpie.webhook_delivery_purge']

function dependencies(kelpie: boolean): JobDependencies {
  return {
    db: scratch.db,
    logger: silentLogger,
    now: () => new Date(),
    store: createMemoryObjectStore(),
    externalRefs: kelpie ? { refreshItem: () => Promise.reject(new Error('No job was sent, so none may run.')) } : null,
  }
}

const schedules = async () => (await boss.getSchedules()).map((schedule) => schedule.name).toSorted()

describe('the worker’s jobs', () => {
  it('include Kelpie’s only when the instance has Kelpie', () => {
    expect(jobDefinitions(dependencies(true)).map((job) => job.name)).toEqual([...CORE_JOBS, ...KELPIE_JOBS])
    expect(jobDefinitions(dependencies(false)).map((job) => job.name)).toEqual(CORE_JOBS)
  })

  it('lose the schedule pg-boss kept once Kelpie is off, and get it back when it is on again', async () => {
    const options = { pollingIntervalSeconds: 60 }

    expect(await registerJobs(boss, dependencies(true), options)).toBe(6)
    expect(await schedules()).toEqual([...CORE_JOBS, 'kelpie.webhook_delivery_purge'].toSorted())

    expect(await registerJobs(boss, dependencies(false), options)).toBe(4)
    expect(await schedules()).toEqual(CORE_JOBS.toSorted())

    // Twice, as every restart of the worker does.
    await registerJobs(boss, dependencies(false), options)
    expect(await schedules()).toEqual(CORE_JOBS.toSorted())

    await registerJobs(boss, dependencies(true), options)
    expect(await schedules()).toContain('kelpie.webhook_delivery_purge')
  })
})
