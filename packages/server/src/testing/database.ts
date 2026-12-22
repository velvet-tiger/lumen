import type { EnvironmentSource } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import type { DatabaseConnection } from '../db/connection.ts'
import { runMigrations } from '../db/migrations.ts'
import { fixtureInstance } from './fixtureInstance/instance.ts'
import { silentLogger } from './logger.ts'
import { ensureDatabaseExists, testDatabaseUrl } from './scratchDatabase.ts'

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

/** Creates, migrates and connects to this worker's test database. */
export async function connectTestDatabase(source: EnvironmentSource = process.env): Promise<TestDatabase> {
  const url = testDatabaseUrl(source)

  await ensureDatabaseExists(url)
  await runMigrations(url, fixtureInstance.migrationsFolder, silentLogger)

  return { ...connectDatabase(url), url }
}
