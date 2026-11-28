import { ConfigError, parseDatabaseConfig } from './config.ts'
import { jobDefinitions } from './jobs/definitions.ts'
import { JobQueueStartError, registerJob, startJobQueue } from './jobs/queue.ts'
import { createLogger, stdoutSink } from './logger.ts'
import { onShutdown } from './shutdown.ts'

/** How often an idle worker checks for new jobs. */
const POLLING_INTERVAL_SECONDS = 2

/** Entry point for the background worker. Processes every job in `jobs/definitions.ts`. */
async function main(): Promise<void> {
  const config = parseDatabaseConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  const boss = await startJobQueue({ databaseUrl: config.databaseUrl, logger, maintenance: true })

  for (const definition of jobDefinitions) {
    await registerJob(boss, definition, { pollingIntervalSeconds: POLLING_INTERVAL_SECONDS })
  }

  logger.info('worker started', { jobs: jobDefinitions.length })

  onShutdown(logger, () => boss.stop({ graceful: true, close: true }))
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError || error instanceof JobQueueStartError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
