import { ConfigError, parseWorkerConfig } from './config.ts'
import { connectDatabase } from './db/connection.ts'
import { jobDefinitions } from './jobs/definitions.ts'
import { JobQueueStartError, registerJob, startJobQueue } from './jobs/queue.ts'
import { createLogger, stdoutSink } from './logger.ts'
import { onShutdown } from './shutdown.ts'
import { createS3ObjectStore } from './storage/s3ObjectStore.ts'

/** How often an idle worker checks for new jobs. */
const POLLING_INTERVAL_SECONDS = 2

/** Entry point for the background worker. Processes every job in `jobs/definitions.ts`. */
async function main(): Promise<void> {
  const config = parseWorkerConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  const database = connectDatabase(config.databaseUrl)
  const boss = await startJobQueue({ databaseUrl: config.databaseUrl, logger, maintenance: true })
  const definitions = jobDefinitions({ db: database.db, logger, now: () => new Date(), store: createS3ObjectStore(config.storage) })

  for (const definition of definitions) {
    await registerJob(boss, definition, { pollingIntervalSeconds: POLLING_INTERVAL_SECONDS })
  }

  logger.info('worker started', { jobs: definitions.length })

  onShutdown(logger, async () => {
    await boss.stop({ graceful: true, close: true })
    await database.close()
  })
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
