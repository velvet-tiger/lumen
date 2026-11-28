import { fileURLToPath } from 'node:url'

import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { PgBoss } from 'pg-boss'

import type { Logger } from '../logger.ts'
import { connectDatabase } from './connection.ts'

/** The SQL migrations drizzle-kit generates from the schema barrel. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url))

/**
 * Brings a database up to date: Lumen's own migrations, then pg-boss's schema.
 *
 * Safe to re-run. Drizzle records applied migrations in its own table and skips
 * them, and pg-boss creates or upgrades its schema only when it is missing or
 * older than the installed version.
 */
export async function runMigrations(databaseUrl: string, logger: Logger): Promise<void> {
  const connection = connectDatabase(databaseUrl)

  try {
    await migrate(connection.db, { migrationsFolder: MIGRATIONS_FOLDER })
    logger.info('applied database migrations', { folder: MIGRATIONS_FOLDER })
  } finally {
    await connection.close()
  }

  await installJobSchema(databaseUrl)
  logger.info('installed job queue schema')
}

/** Starts pg-boss once with maintenance off, so it creates or upgrades its schema, then stops it. */
async function installJobSchema(databaseUrl: string): Promise<void> {
  const boss = new PgBoss({ connectionString: databaseUrl, supervise: false, schedule: false, migrate: true })
  await boss.start()
  await boss.stop({ graceful: false, close: true })
}
