import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { serve } from '@hono/node-server'

// A bad instance throws on import, so the server never reaches listen.
import { serverInstanceContract } from '../instance/server/instance.ts'
import { createApp } from './app.ts'
import { createAuth } from './auth/createAuth.ts'
import { mcpResourceOf } from './auth/oauthProviderPlugin.ts'
import { createInvitationLookup } from './auth/invitations.ts'
import { ConfigError, parseServerConfig } from './config.ts'
import { connectDatabase } from './db/connection.ts'
import { createDatabaseProbe } from './db/probe.ts'
import { createLogger, stdoutSink } from './logger.ts'
import { CREDENTIAL_RATE_LIMITS, createCredentialLimiter } from './rateLimit/credentialLimiter.ts'
import { databaseRateLimitRecorder } from './rateLimit/rateLimitRefusal.ts'
import { RECORD_TYPES } from './records/registry.ts'
import { createActivityService } from './services/activity.ts'
import { createApiKeyService } from './services/apiKeys.ts'
import { createAttachmentService } from './services/attachments.ts'
import { createAuditService } from './services/audit.ts'
import { createContractingEntityService } from './services/contractingEntities.ts'
import { createExternalRefService } from './services/externalRefs.ts'
import { createExternalRefProviderRegistry } from './externalRefs/provider.ts'
import { createKelpieContactsCache, createKelpieProvider } from './externalRefs/kelpieProvider.ts'
import { createPlatformAdminService } from './services/platformAdmin.ts'
import { createHandbookService } from './services/handbook.ts'
import { COVERAGE_LIMITS, createCoverageService } from './services/coverage.ts'
import { createLinkService } from './services/links.ts'
import { createOAuthConnectionService } from './services/oauthConnections.ts'
import { createRecordService } from './services/records.ts'
import { createSearchService } from './services/search.ts'
import { postgresSearchIndex } from './search/postgresSearchIndex.ts'
import { createTagService } from './services/tags.ts'
import { createKelpieConnectionService } from './services/kelpieConnections.ts'
import { createKelpieWebhookService } from './services/kelpieWebhooks.ts'
import { pgBossJobSender } from './jobs/jobSender.ts'
import { KELPIE_WEBHOOK_REFRESH_JOB, KELPIE_WEBHOOK_REFRESH_QUEUE } from './jobs/kelpieWebhookRefresh.ts'
import { ensureQueue, JobQueueStartError, startJobQueue } from './jobs/queue.ts'
import { createKelpieMemberService, createKelpieMembersCache } from './services/kelpieMembers.ts'
import { createKelpieClient, KELPIE_CHECK_TIMEOUT_MS } from './kelpie/kelpieClient.ts'
import { createSearchBudget, KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, KELPIE_SEARCHES_PER_MINUTE } from './kelpie/searchBudget.ts'
import { createSecretCipher } from './crypto/secretCipher.ts'
import { createWorkspaceService } from './services/workspaces.ts'
import { onShutdown } from './shutdown.ts'
import { createS3ObjectStore } from './storage/s3ObjectStore.ts'
import { WebBundleError } from './webBundle.ts'

/** Where `npm run build` puts the UI. */
const WEB_BUILD_DIRECTORY = fileURLToPath(new URL('../../dist/web', import.meta.url))

/** Entry point for the web service: REST, the health check, and the built UI when there is one. */
async function main(): Promise<void> {
  const config = parseServerConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  logger.info('instance loaded', {
    sections: serverInstanceContract.sections.sections.length,
    recordTypes: serverInstanceContract.recordTypes.length,
  })
  const connection = connectDatabase(config.databaseUrl)

  const hasBuild = existsSync(WEB_BUILD_DIRECTORY)

  if (!hasBuild) {
    logger.warn('no UI build found; serving the API only. Under `make dev`, Vite serves the UI. To serve it from here, run `make build`', {
      directory: WEB_BUILD_DIRECTORY,
    })
  }

  const invitations = createInvitationLookup(connection.db)
  const now = () => new Date()
  const auth = createAuth({ config: config.auth, db: connection.db, logger, invitations, now })
  const sessionAccess = { allowedDomains: config.auth.allowedDomains, isInvited: invitations.isInvited }
  const records = createRecordService({ db: connection.db, registry: RECORD_TYPES, logger, now })
  const cipher = createSecretCipher(config.secretEncryptionKey)
  const kelpieClient = createKelpieClient({ fetch, timeoutMs: KELPIE_CHECK_TIMEOUT_MS })
  // A monotonic clock, as for the request limits below.
  const searchBudget = createSearchBudget({ perWindow: KELPIE_SEARCHES_PER_MINUTE, perCallerPerWindow: KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, now: () => performance.timeOrigin + performance.now() })
  // Contacts are held in memory only, and the cache's clock is the same monotonic clock as the search budget.
  const contactsCache = createKelpieContactsCache(() => performance.timeOrigin + performance.now())
  // The web service only sends jobs: the worker runs maintenance and processes them.
  const boss = await startJobQueue({ databaseUrl: config.databaseUrl, logger, maintenance: false })
  await ensureQueue(boss, KELPIE_WEBHOOK_REFRESH_JOB, KELPIE_WEBHOOK_REFRESH_QUEUE)
  const providers = createExternalRefProviderRegistry([createKelpieProvider({ db: connection.db, cipher, client: kelpieClient, logger, searchBudget, contactsCache })])
  const app = createApp({
    logger,
    probe: createDatabaseProbe(connection.db),
    auth,
    sessionAccess,
    workspaces: createWorkspaceService({
      db: connection.db,
      changes: auth.workspaces,
      logger,
      allowedDomains: config.auth.allowedDomains,
      now,
    }),
    activity: createActivityService({ db: connection.db, registry: RECORD_TYPES, now }),
    audit: createAuditService({ db: connection.db }),
    admin: createPlatformAdminService({
      db: connection.db,
      changes: auth.workspaces,
      logger,
      allowedDomains: config.auth.allowedDomains,
      now,
    }),
    contractingEntities: createContractingEntityService({ db: connection.db, logger, now }),
    records,
    recordTypes: RECORD_TYPES,
    search: createSearchService({ db: connection.db, registry: RECORD_TYPES, index: postgresSearchIndex(connection.db), records }),
    links: createLinkService({ db: connection.db, registry: RECORD_TYPES, logger, now }),
    coverage: createCoverageService({ db: connection.db, registry: RECORD_TYPES, now, limits: COVERAGE_LIMITS }),
    externalRefs: createExternalRefService({ db: connection.db, registry: RECORD_TYPES, providers, records, logger, now }),
    apiKeys: createApiKeyService({ db: connection.db, auth, access: sessionAccess, now }),
    oauthConnections: createOAuthConnectionService({
      db: connection.db,
      oauth: auth.oauth,
      mcpResource: mcpResourceOf(new URL(config.auth.url)),
      access: sessionAccess,
      now,
      logger,
    }),
    attachments: createAttachmentService({
      db: connection.db,
      registry: RECORD_TYPES,
      store: createS3ObjectStore(config.storage),
      maxBytes: config.attachments.maxBytes,
      logger,
      now,
    }),
    attachmentMaxBytes: config.attachments.maxBytes,
    tags: createTagService({ db: connection.db, registry: RECORD_TYPES, logger, now }),
    kelpie: createKelpieConnectionService({
      db: connection.db,
      cipher,
      client: kelpieClient,
      logger,
      now,
      publicOrigin: config.auth.url,
    }),
    kelpieWebhooks: createKelpieWebhookService({ db: connection.db, cipher, jobs: pgBossJobSender(boss), logger, now }),
    kelpieMembers: createKelpieMemberService({
      db: connection.db,
      registry: RECORD_TYPES,
      cipher,
      client: kelpieClient,
      logger,
      // Members are held in memory only, on the same monotonic clock as the contacts cache.
      membersCache: createKelpieMembersCache(() => performance.timeOrigin + performance.now()),
    }),
    handbook: createHandbookService({ db: connection.db, registry: RECORD_TYPES, logger, now }),
    sections: serverInstanceContract.sections,
    rateLimits: {
      // A monotonic clock: a wall-clock jump forward, later corrected, cannot hold credentials in a future window.
      limiter: createCredentialLimiter({ limits: CREDENTIAL_RATE_LIMITS, now: () => performance.timeOrigin + performance.now() }),
      recordExceeded: databaseRateLimitRecorder(connection.db),
    },
    publicOrigin: config.auth.url,
    webDirectory: hasBuild ? WEB_BUILD_DIRECTORY : null,
  })

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    logger.info('listening', { port: info.port })
  })

  onShutdown(logger, async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    await boss.stop({ graceful: true, close: true })
    await connection.close()
  })
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError || error instanceof WebBundleError || error instanceof JobQueueStartError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
