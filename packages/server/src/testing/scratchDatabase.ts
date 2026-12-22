import { randomUUID } from 'node:crypto'

import postgres from 'postgres'

import { parseTestConfig } from '../config.ts'
import type { EnvironmentSource } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import type { DatabaseConnection } from '../db/connection.ts'

/*
 * An empty database for one test. An instance's tests use it through the
 * `/testing` entry, so it loads neither Vitest nor the fixture instance.
 */

/** The database URL for this Vitest worker. */
export function testDatabaseUrl(source: EnvironmentSource): string {
  const config = parseTestConfig(source)

  if (config.vitestPoolId === null) {
    return config.testDatabaseUrl
  }

  const url = new URL(config.testDatabaseUrl)
  url.pathname = `${url.pathname}_${config.vitestPoolId}`
  return url.toString()
}

function databaseName(url: string): string {
  const name = new URL(url).pathname.replace(/^\//u, '')

  if (!/^[a-z0-9_]+$/u.test(name)) {
    throw new Error(`A test database name must be lowercase letters, digits and underscores. Got "${name}".`)
  }

  return name
}

/** Creates the database if it does not exist. Connects to the server's `postgres` database to do it. */
export async function ensureDatabaseExists(url: string): Promise<void> {
  const name = databaseName(url)
  const adminUrl = new URL(url)
  adminUrl.pathname = '/postgres'

  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => undefined })

  try {
    const existing = await admin`select 1 from pg_database where datname = ${name}`

    if (existing.length === 0) {
      // The name is checked above, so it is safe to put in the statement.
      await admin.unsafe(`create database "${name}"`)
    }
  } finally {
    await admin.end({ timeout: 5 })
  }
}

/** A database of its own for one test, empty and unmigrated, and how to remove it. */
export interface ScratchDatabase extends DatabaseConnection {
  readonly url: string
  /** Closes the connection and drops the database. Safe to call once the test is done, pass or fail. */
  readonly drop: () => Promise<void>
}

/**
 * Creates an empty database next to this worker's test database, with a
 * unique name, for a test that must change the schema, such as running a
 * migration on rows seeded at an earlier version. Nothing else uses it, so
 * no lock it takes can hold up another test.
 */
export async function createScratchDatabase(label: string, source: EnvironmentSource = process.env): Promise<ScratchDatabase> {
  const url = new URL(testDatabaseUrl(source))
  url.pathname = `/${databaseName(url.toString())}_${label}_${randomUUID().replaceAll('-', '')}`
  const scratchUrl = url.toString()
  const name = databaseName(scratchUrl)

  await ensureDatabaseExists(scratchUrl)
  const connection = connectDatabase(scratchUrl)

  return {
    ...connection,
    url: scratchUrl,
    drop: async () => {
      await connection.close()

      const adminUrl = new URL(scratchUrl)
      adminUrl.pathname = '/postgres'
      const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => undefined })

      try {
        // The name is checked by `databaseName`, so it is safe in the statement.
        await admin.unsafe(`drop database if exists "${name}" with (force)`)
      } finally {
        await admin.end({ timeout: 5 })
      }
    },
  }
}
