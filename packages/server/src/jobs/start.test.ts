import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'

import { testDatabaseUrl } from '../testing/scratchDatabase.ts'
import { silentLogger } from '../testing/logger.ts'
import { JobQueueStartError, startJobQueue } from './queue.ts'

/**
 * A database with no pg-boss schema, as a fresh clone has before `make migrate`.
 * It gets its own name so it never shares tables with a migrated suite.
 */
let unmigratedUrl: string
let admin: postgres.Sql

beforeAll(async () => {
  const url = new URL(testDatabaseUrl(process.env))
  url.pathname = `${url.pathname}_unmigrated`
  unmigratedUrl = url.toString()

  const adminUrl = new URL(unmigratedUrl)
  adminUrl.pathname = '/postgres'
  admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => undefined })

  const name = new URL(unmigratedUrl).pathname.slice(1)
  await admin.unsafe(`drop database if exists "${name}"`)
  await admin.unsafe(`create database "${name}"`)
})

afterAll(async () => {
  await admin.unsafe(`drop database if exists "${new URL(unmigratedUrl).pathname.slice(1)}"`)
  await admin.end({ timeout: 5 })
})

describe('startJobQueue', () => {
  it('says to run migrations when the job schema is missing', async () => {
    const start = startJobQueue({ databaseUrl: unmigratedUrl, logger: silentLogger, maintenance: false })

    await expect(start).rejects.toBeInstanceOf(JobQueueStartError)
    await expect(start).rejects.toThrow(/lumen migrate/u)
  })
})
