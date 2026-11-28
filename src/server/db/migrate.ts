import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { createLogger, stdoutSink } from '../logger.ts'
import { runMigrations } from './migrations.ts'

/** Entry point for `npm run migrate`. Applies every pending migration to DATABASE_URL. */
async function main(): Promise<void> {
  const config = parseDatabaseConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)

  await runMigrations(config.databaseUrl, logger)
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
