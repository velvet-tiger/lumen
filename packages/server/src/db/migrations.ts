import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { PgBoss } from 'pg-boss'
import { z } from 'zod'

import type { Logger } from '../logger.ts'
import { connectDatabase } from './connection.ts'
import type { Database } from './connection.ts'

/** The SQL migrations drizzle-kit generates from the schema barrel. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url))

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

/** Drizzle's default tracking table, which core keeps. */
export const CORE_MIGRATIONS_SCHEMA = 'drizzle'
export const CORE_MIGRATIONS_TABLE = '__drizzle_migrations'

/** One migration in a folder's `meta/_journal.json`. `when` is what Drizzle records as `created_at`. */
export interface JournalEntry {
  readonly tag: string
  readonly when: number
}

const journalSchema = z.looseObject({ entries: z.array(z.looseObject({ tag: z.string().min(1), when: z.number().int() })) })

/**
 * Refuses a migrate that Drizzle would get wrong. Names the folder and the
 * migrations it would have skipped without an error.
 */
export class SkippedMigrationsError extends Error {
  readonly folder: string
  readonly tags: readonly string[]

  constructor(folder: string, tags: readonly string[]) {
    super(
      `Migrations in ${folder} are older than the newest migration this database has applied from that folder, but were never applied: ${tags.join(', ')}. ` +
        'Drizzle would skip them without an error. Regenerate them so they come after the applied ones, or apply them by hand, before migrating again.',
    )
    this.name = 'SkippedMigrationsError'
    this.folder = folder
    this.tags = tags
  }
}

/**
 * The journal entries Drizzle would skip. Drizzle applies only entries newer
 * than the newest `created_at` it has recorded, so an entry at or below it
 * with no recorded row of its own is never applied. This happens when a
 * migration from another branch is merged with an older `when`.
 */
export function findSkippedMigrations(entries: readonly JournalEntry[], recorded: readonly number[]): string[] {
  if (recorded.length === 0) {
    return []
  }

  const newest = Math.max(...recorded)
  const applied = new Set(recorded)

  return entries.filter((entry) => entry.when <= newest && !applied.has(entry.when)).map((entry) => entry.tag)
}

/** A migrations journal that is not the JSON drizzle-kit writes. */
export class InvalidJournalError extends Error {
  override readonly name = 'InvalidJournalError'
}

/** Where drizzle-kit keeps a migrations folder's journal. */
export function journalPath(folder: string): string {
  return join(folder, 'meta', '_journal.json')
}

function parseJson(path: string, text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new InvalidJournalError(`The migrations journal ${path} is not JSON`, { cause: error })
    }

    throw error
  }
}

/** The entries of the journal at `path`, given its text. Throws `InvalidJournalError` when it is malformed. Pure. */
export function parseJournal(path: string, text: string): JournalEntry[] {
  const parsed = journalSchema.safeParse(parseJson(path, text))

  if (!parsed.success) {
    throw new InvalidJournalError(`The migrations journal ${path} is not valid`, { cause: parsed.error })
  }

  return parsed.data.entries.map((entry) => ({ tag: entry.tag, when: entry.when }))
}

/** Reads a migrations folder's journal. Throws when it is missing or malformed, as Drizzle would. */
export async function readJournal(folder: string): Promise<JournalEntry[]> {
  const path = journalPath(folder)

  return parseJournal(path, await readFile(path, 'utf8'))
}

/** The `created_at` of every migration a tracking table records. None when the table does not exist yet. */
export async function readRecordedMigrations(db: Database, schema: string, table: string): Promise<number[]> {
  const qualified = `${schema}.${table}`
  const [exists] = await db.execute<{ found: string | null }>(sql`select to_regclass(${qualified})::text as found`)

  if (exists === undefined || exists.found === null) {
    return []
  }

  const rows = await db.execute<{ createdAt: string }>(sql`select created_at::text as "createdAt" from ${sql.identifier(schema)}.${sql.identifier(table)}`)

  return rows.map((row) => Number(row.createdAt))
}

/** Throws `SkippedMigrationsError` when Drizzle would skip any of a folder's migrations. */
async function refuseSkippedMigrations(db: Database, folder: string, schema: string, table: string): Promise<void> {
  const skipped = findSkippedMigrations(await readJournal(folder), await readRecordedMigrations(db, schema, table))

  if (skipped.length > 0) {
    throw new SkippedMigrationsError(folder, skipped)
  }
}

/**
 * Brings a database up to date: core's migrations, then the instance's if it
 * has any, then pg-boss's schema. Core runs first because an instance table may
 * reference a core table.
 *
 * Safe to re-run. Drizzle records applied migrations in one table per folder
 * and skips them, and pg-boss creates or upgrades its schema only when it is
 * missing or older than the installed version.
 */
export async function runMigrations(databaseUrl: string, instanceMigrationsFolder: string | null, logger: Logger): Promise<void> {
  const connection = connectDatabase(databaseUrl)

  try {
    await applyCoreMigrations(connection.db)
    logger.info('applied core database migrations', { folder: MIGRATIONS_FOLDER })

    if (instanceMigrationsFolder === null) {
      logger.info('the instance has no database migrations')
    } else {
      await applyInstanceMigrations(connection.db, instanceMigrationsFolder)
      logger.info('applied instance database migrations', { folder: instanceMigrationsFolder })
    }
  } finally {
    await connection.close()
  }

  await installJobSchema(databaseUrl)
  logger.info('installed job queue schema')
}

/** Applies core's migrations, recorded in Drizzle's default table. Refuses first if any would be skipped. */
async function applyCoreMigrations(db: Database): Promise<void> {
  await refuseSkippedMigrations(db, MIGRATIONS_FOLDER, CORE_MIGRATIONS_SCHEMA, CORE_MIGRATIONS_TABLE)
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
}

/** Applies an instance's migrations, recorded in the instance's own table. Refuses first if any would be skipped. */
export async function applyInstanceMigrations(db: Database, migrationsFolder: string): Promise<void> {
  await refuseSkippedMigrations(db, migrationsFolder, INSTANCE_MIGRATIONS_SCHEMA, INSTANCE_MIGRATIONS_TABLE)
  await migrate(db, { migrationsFolder, migrationsSchema: INSTANCE_MIGRATIONS_SCHEMA, migrationsTable: INSTANCE_MIGRATIONS_TABLE })
}

/** Starts pg-boss once with maintenance off, so it creates or upgrades its schema, then stops it. */
async function installJobSchema(databaseUrl: string): Promise<void> {
  const boss = new PgBoss({ connectionString: databaseUrl, supervise: false, schedule: false, migrate: true })
  await boss.start()
  await boss.stop({ graceful: false, close: true })
}
