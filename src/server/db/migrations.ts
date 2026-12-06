import { fileURLToPath } from 'node:url'

import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { PgBoss } from 'pg-boss'

import type { Logger } from '../logger.ts'
import { connectDatabase } from './connection.ts'
import type { Database } from './connection.ts'

/** The SQL migrations drizzle-kit generates from the schema barrel. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url))

/**
 * The instance's own migrations, generated from `src/instance/server/db/schema.ts`
 * (ADR-0020 step 6). Only `npm run migrate` applies this folder. Core tests pass
 * the fixture instance's folder, so an adopter's tables never reach the core suite.
 */
export const INSTANCE_MIGRATIONS_FOLDER = fileURLToPath(new URL('../../instance/server/db/migrations', import.meta.url))

/**
 * Where the instance's applied migrations are recorded. Drizzle's migrator reads
 * only the newest `created_at` in its table and applies every journal entry
 * newer than it. If core and the instance shared one table, an instance
 * migration generated after a core one would make that later core migration
 * look applied, and it would be skipped without an error. So the instance gets
 * a table of its own. Core keeps Drizzle's default table: renaming it would make
 * every existing database run every core migration again.
 */
export const INSTANCE_MIGRATIONS_SCHEMA = 'drizzle'
export const INSTANCE_MIGRATIONS_TABLE = '__drizzle_instance_migrations'

/**
 * Brings a database up to date: core's migrations, then the instance's, then
 * pg-boss's schema. Core runs first because an instance table may reference a
 * core table.
 *
 * Safe to re-run. Drizzle records applied migrations in one table per folder
 * and skips them, and pg-boss creates or upgrades its schema only when it is
 * missing or older than the installed version.
 */
export async function runMigrations(databaseUrl: string, instanceMigrationsFolder: string, logger: Logger): Promise<void> {
  const connection = connectDatabase(databaseUrl)

  try {
    await applyCoreMigrations(connection.db)
    logger.info('applied core database migrations', { folder: MIGRATIONS_FOLDER })

    await applyInstanceMigrations(connection.db, instanceMigrationsFolder)
    logger.info('applied instance database migrations', { folder: instanceMigrationsFolder })
  } finally {
    await connection.close()
  }

  await installJobSchema(databaseUrl)
  logger.info('installed job queue schema')
}

/** Applies core's migrations, recorded in Drizzle's default table. */
async function applyCoreMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
}

/** Applies an instance's migrations, recorded in the instance's own table. */
export async function applyInstanceMigrations(db: Database, migrationsFolder: string): Promise<void> {
  await migrate(db, { migrationsFolder, migrationsSchema: INSTANCE_MIGRATIONS_SCHEMA, migrationsTable: INSTANCE_MIGRATIONS_TABLE })
}

/** Starts pg-boss once with maintenance off, so it creates or upgrades its schema, then stops it. */
async function installJobSchema(databaseUrl: string): Promise<void> {
  const boss = new PgBoss({ connectionString: databaseUrl, supervise: false, schedule: false, migrate: true })
  await boss.start()
  await boss.stop({ graceful: false, close: true })
}
