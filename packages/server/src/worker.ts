import { checkBetterAuthInstall } from './auth/betterAuthInstall.ts'
import { parseWorkerConfig, requiredEncryptionKey } from './config.ts'
import { createSecretCipher } from './crypto/secretCipher.ts'
import { connectDatabase } from './db/connection.ts'
import { exitOnExpectedError } from './expectedErrors.ts'
import { createExternalRefProviderRegistry } from './externalRefs/provider.ts'
import { checkServerInstance } from './instance/serverInstance.ts'
import type { CheckedServerInstance, ServerInstance } from './instance/serverInstance.ts'
import { registerJobs } from './jobs/definitions.ts'
import { startJobQueue } from './jobs/queue.ts'
import { kelpieClientForServer, kelpieProviderFor } from './kelpie/startKelpie.ts'
import { createLogger, stdoutSink } from './logger.ts'
import { createExternalRefService } from './services/externalRefs.ts'
import { createRecordService } from './services/records.ts'
import { onShutdown } from './shutdown.ts'
import { createS3ObjectStore } from './storage/s3ObjectStore.ts'

/** How often an idle worker checks for new jobs. */
const POLLING_INTERVAL_SECONDS = 2

export type LumenWorkerOptions = {
  readonly instance: ServerInstance
}

/**
 * Starts the background worker for an instance. Processes every job in
 * `jobs/definitions.ts`. Checks the install and the instance first, as `startLumenServer` does.
 */
export async function startLumenWorker({ instance }: LumenWorkerOptions): Promise<void> {
  await exitOnExpectedError(() => {
    // The worker signs nobody in, but the package's entry loads Better Auth in its process too.
    checkBetterAuthInstall()

    return runWorker(checkServerInstance(instance))
  })
}

async function runWorker(instance: CheckedServerInstance): Promise<void> {
  const hasKelpie = instance.externalRefProviders.kelpie
  const config = parseWorkerConfig(process.env, { encryptionKeyRequired: hasKelpie })
  const logger = createLogger(config.logLevel, stdoutSink)
  const database = connectDatabase(config.databaseUrl)
  const boss = await startJobQueue({ databaseUrl: config.databaseUrl, logger, maintenance: true })
  const now = () => new Date()
  // Only the Kelpie webhook refresh fetches an item here, so the instance's own providers are never created.
  const externalRefs = hasKelpie
    ? createExternalRefService({
        db: database.db,
        registry: instance.recordTypes,
        providers: createExternalRefProviderRegistry([
          kelpieProviderFor({ db: database.db, cipher: createSecretCipher(requiredEncryptionKey(config)), client: kelpieClientForServer(), logger }),
        ]),
        records: createRecordService({ db: database.db, registry: instance.recordTypes, logger, now }),
        logger,
        now,
      })
    : null
  const jobs = await registerJobs(boss, { db: database.db, logger, now, store: createS3ObjectStore(config.storage), externalRefs }, { pollingIntervalSeconds: POLLING_INTERVAL_SECONDS })

  logger.info('worker started', { jobs })

  onShutdown(logger, async () => {
    await boss.stop({ graceful: true, close: true })
    await database.close()
  })
}
