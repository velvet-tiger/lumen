import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { registerJob, startJobQueue } from './queue.ts'
import type { JobDefinition } from './queue.ts'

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

describe('job queue', () => {
  it('processes an enqueued job', async () => {
    const received = Promise.withResolvers<{ greeting: string }>()
    const definition: JobDefinition<{ greeting: string }> = {
      name: 'test.echo',
      handle: async (data) => received.resolve(data),
    }

    await registerJob(boss, definition, { pollingIntervalSeconds: 0.5 })
    await boss.send(definition.name, { greeting: 'hello' })

    await expect(received.promise).resolves.toEqual({ greeting: 'hello' })
  })

  it('can register the same queue again, as a restarted worker does', async () => {
    const definition: JobDefinition<object> = { name: 'test.reregister', handle: async () => undefined }

    await registerJob(boss, definition, { pollingIntervalSeconds: 0.5 })
    await expect(registerJob(boss, definition, { pollingIntervalSeconds: 0.5 })).resolves.toBeUndefined()
  })
})
