import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import postgres from 'postgres'

import { parseTestConfig } from '../config.ts'
import type { EnvironmentSource } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import type { DatabaseConnection } from '../db/connection.ts'
import { runMigrations } from '../db/migrations.ts'
import { silentLogger } from './logger.ts'

/**
 * A migrated database for integration tests.
 *
 * Tests run against the same local Postgres as development, on the database
 * TEST_DATABASE_URL names, suffixed with the Vitest worker id so test files can
 * run in parallel without sharing tables. The first file a worker runs creates
 * and migrates its database; later files reuse it.
 *
 * Without TEST_DATABASE_URL the suite fails with a message saying how to fix
 * it. It does not skip: a green run must mean the database tests ran.
 */

export interface TestDatabase extends DatabaseConnection {
  readonly url: string
}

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
async function ensureDatabaseExists(url: string): Promise<void> {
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

/**
 * The fixture instance's migrations folder. It holds no migrations, so core
 * tests run against core's tables only, whatever tables the adopter's
 * instance adds (ADR-0020 step 6).
 */
export const FIXTURE_INSTANCE_MIGRATIONS_FOLDER = fileURLToPath(new URL('./fixtureInstance/migrations', import.meta.url))

/** Creates, migrates and connects to this worker's test database. */
export async function connectTestDatabase(source: EnvironmentSource = process.env): Promise<TestDatabase> {
  const url = testDatabaseUrl(source)

  await ensureDatabaseExists(url)
  await runMigrations(url, FIXTURE_INSTANCE_MIGRATIONS_FOLDER, silentLogger)

  return { ...connectDatabase(url), url }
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
