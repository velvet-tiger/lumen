import { randomUUID } from 'node:crypto'

import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { pgBossJobSender } from './jobSender.ts'
import { ensureQueue, startJobQueue } from './queue.ts'

/** Queuing a job inside the caller's transaction (VEL-562, ADR-0028). */

let database: TestDatabase
let boss: PgBoss

const QUEUE = 'test.job_sender'

beforeAll(async () => {
  database = await connectTestDatabase()
  boss = await startJobQueue({ databaseUrl: database.url, logger: silentLogger, maintenance: false })
  await ensureQueue(boss, QUEUE, undefined)
})

afterAll(async () => {
  await boss.stop({ graceful: false, close: true })
  await database.close()
})

class RolledBack extends Error {}

/** The jobs on the test queue whose data carries `marker`. */
async function jobsMarked(marker: string): Promise<number> {
  const jobs = await boss.findJobs(QUEUE, { data: { marker } })

  return jobs.length
}

describe('queuing a job inside a transaction', () => {
  it('queues the job when the transaction commits', async () => {
    const marker = randomUUID()

    await database.db.transaction(async (tx) => {
      await pgBossJobSender(boss).send(tx, QUEUE, { marker })
    })

    expect(await jobsMarked(marker)).toBe(1)
  })

  it('leaves no job when the transaction rolls back', async () => {
    const marker = randomUUID()

    await expect(
      database.db.transaction(async (tx) => {
        await pgBossJobSender(boss).send(tx, QUEUE, { marker })
        throw new RolledBack('roll back')
      }),
    ).rejects.toBeInstanceOf(RolledBack)

    expect(await jobsMarked(marker)).toBe(0)
  })
})
