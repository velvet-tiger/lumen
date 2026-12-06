import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { createLogger, stdoutSink } from '../logger.ts'
import { INSTANCE_MIGRATIONS_FOLDER, runMigrations, SkippedMigrationsError } from './migrations.ts'

/** Entry point for `npm run migrate`. Applies every pending core migration, then every pending instance migration, to DATABASE_URL. */
async function main(): Promise<void> {
  const config = parseDatabaseConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)

  await runMigrations(config.databaseUrl, INSTANCE_MIGRATIONS_FOLDER, logger)
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError || error instanceof SkippedMigrationsError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
