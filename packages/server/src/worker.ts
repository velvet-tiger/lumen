import { checkBetterAuthInstall } from './auth/betterAuthInstall.ts'
import { parseWorkerConfig } from './config.ts'
import { createSecretCipher } from './crypto/secretCipher.ts'
import { connectDatabase } from './db/connection.ts'
import { exitOnExpectedError } from './expectedErrors.ts'
import { createKelpieContactsCache, createKelpieProvider } from './externalRefs/kelpieProvider.ts'
import { createExternalRefProviderRegistry } from './externalRefs/provider.ts'
import { checkServerInstance } from './instance/serverInstance.ts'
import type { CheckedServerInstance, ServerInstance } from './instance/serverInstance.ts'
import { jobDefinitions } from './jobs/definitions.ts'
import { registerJob, startJobQueue } from './jobs/queue.ts'
import { createKelpieClient, KELPIE_CHECK_TIMEOUT_MS } from './kelpie/kelpieClient.ts'
import { createSearchBudget, KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, KELPIE_SEARCHES_PER_MINUTE } from './kelpie/searchBudget.ts'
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
  const config = parseWorkerConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  const database = connectDatabase(config.databaseUrl)
  const boss = await startJobQueue({ databaseUrl: config.databaseUrl, logger, maintenance: true })
  const now = () => new Date()
  // The webhook refresh reads Kelpie through the same provider the web service uses. The worker never searches,
  // so its search budget is never drawn on, and its contacts cache is never read; both are here because the provider needs them.
  const monotonicNow = () => performance.timeOrigin + performance.now()
  const provider = createKelpieProvider({
    db: database.db,
    cipher: createSecretCipher(config.secretEncryptionKey),
    client: createKelpieClient({ fetch, timeoutMs: KELPIE_CHECK_TIMEOUT_MS }),
    logger,
    searchBudget: createSearchBudget({ perWindow: KELPIE_SEARCHES_PER_MINUTE, perCallerPerWindow: KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, now: monotonicNow }),
    contactsCache: createKelpieContactsCache(monotonicNow),
  })
  const externalRefs = createExternalRefService({
    db: database.db,
    registry: instance.recordTypes,
    providers: createExternalRefProviderRegistry([provider]),
    records: createRecordService({ db: database.db, registry: instance.recordTypes, logger, now }),
    logger,
    now,
  })
  const definitions = jobDefinitions({ db: database.db, logger, now, store: createS3ObjectStore(config.storage), externalRefs })

  for (const definition of definitions) {
    await registerJob(boss, definition, { pollingIntervalSeconds: POLLING_INTERVAL_SECONDS })
  }

  logger.info('worker started', { jobs: definitions.length })

  onShutdown(logger, async () => {
    await boss.stop({ graceful: true, close: true })
    await database.close()
  })
}
