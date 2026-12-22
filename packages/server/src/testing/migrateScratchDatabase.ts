import { INSTANCE_MIGRATIONS_SCHEMA, INSTANCE_MIGRATIONS_TABLE, readJournal, readRecordedMigrations, runMigrations } from '../db/migrations.ts'
import { checkServerInstance } from '../instance/serverInstance.ts'
import type { ServerInstance } from '../instance/serverInstance.ts'
import { silentLogger } from './logger.ts'
import { createScratchDatabase } from './scratchDatabase.ts'

/** An instance's migrations, by tag, oldest first. */
export type ScratchMigration = {
  /** Every migration in the instance's journal. */
  readonly declared: readonly string[]
  /** Those the new database recorded as applied. */
  readonly applied: readonly string[]
}

/**
 * Creates a database, applies core's migrations and then the instance's, as
 * `migrate` does, and removes the database again. Rejects when a migration
 * fails. Needs `TEST_DATABASE_URL`.
 */
export async function migrateScratchDatabase(instance: ServerInstance): Promise<ScratchMigration> {
  const { migrationsFolder } = checkServerInstance(instance)
  const scratch = await createScratchDatabase('instance')

  try {
    await runMigrations(scratch.url, migrationsFolder, silentLogger)

    const journal = migrationsFolder === null ? [] : await readJournal(migrationsFolder)
    const recorded = new Set(await readRecordedMigrations(scratch.db, INSTANCE_MIGRATIONS_SCHEMA, INSTANCE_MIGRATIONS_TABLE))

    return {
      declared: journal.map((entry) => entry.tag),
      applied: journal.filter((entry) => recorded.has(entry.when)).map((entry) => entry.tag),
    }
  } finally {
    await scratch.drop()
  }
}
