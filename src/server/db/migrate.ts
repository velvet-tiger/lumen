import type { LumenCommand } from '../command.ts'
import { parseDatabaseConfig } from '../config.ts'
import { createLogger, stdoutSink } from '../logger.ts'
import { runMigrations } from './migrations.ts'

/** The command behind `npm run migrate`. Applies every pending core migration, then every pending instance migration, to DATABASE_URL. */
export const migrateCommand: LumenCommand = async ({ instance }) => {
  const config = parseDatabaseConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)

  await runMigrations(config.databaseUrl, instance.migrationsFolder, logger)
  return 0
}
