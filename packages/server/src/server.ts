import { existsSync } from 'node:fs'

import { serve } from '@hono/node-server'

import { createApp } from './app.ts'
import { checkBetterAuthInstall } from './auth/betterAuthInstall.ts'
import { createAuth } from './auth/createAuth.ts'
import { mcpResourceOf } from './auth/oauthProviderPlugin.ts'
import { createInvitationLookup } from './auth/invitations.ts'
import { parseServerConfig } from './config.ts'
import { connectDatabase } from './db/connection.ts'
import { createDatabaseProbe } from './db/probe.ts'
import { exitOnExpectedError } from './expectedErrors.ts'
import { startExtensions } from './extensions/runExtension.ts'
import { checkServerInstance } from './instance/serverInstance.ts'
import type { CheckedServerInstance, ServerInstance } from './instance/serverInstance.ts'
import { createLogger, stdoutSink } from './logger.ts'
import { CREDENTIAL_RATE_LIMITS, createCredentialLimiter } from './rateLimit/credentialLimiter.ts'
import { databaseRateLimitRecorder } from './rateLimit/rateLimitRefusal.ts'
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
import { ensureQueue, startJobQueue } from './jobs/queue.ts'
import { createKelpieMemberService, createKelpieMembersCache } from './services/kelpieMembers.ts'
import { createKelpieClient, KELPIE_CHECK_TIMEOUT_MS } from './kelpie/kelpieClient.ts'
import { createSearchBudget, KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, KELPIE_SEARCHES_PER_MINUTE } from './kelpie/searchBudget.ts'
import { createSecretCipher } from './crypto/secretCipher.ts'
import { createWorkspaceService } from './services/workspaces.ts'
import { onShutdown } from './shutdown.ts'
import { checkWebDirectory } from './webBundle.ts'
import { createS3ObjectStore } from './storage/s3ObjectStore.ts'

export type LumenServerOptions = {
  readonly instance: ServerInstance
  /** The absolute path where the consumer's build puts the UI. Every file in it is public. When nothing is there, the server serves the API only. */
  readonly webDirectory: string
}

/**
 * Starts the web service for an instance: REST, MCP, the health check, and the
 * built UI when there is one. Checks the installed Better Auth packages and
 * the instance first. A bad install, instance or setting prints one line and exits 1, before anything is opened.
 */
export async function startLumenServer({ instance, webDirectory }: LumenServerOptions): Promise<void> {
  await exitOnExpectedError(() => {
    checkBetterAuthInstall()

    return serveInstance(checkServerInstance(instance), checkWebDirectory(webDirectory))
  })
}

async function serveInstance(instance: CheckedServerInstance, webDirectory: string): Promise<void> {
  const config = parseServerConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  logger.info('instance loaded', {
    sections: instance.sections.sections.length,
    recordTypes: instance.recordTypes.types.length,
    extensions: instance.extensions.length,
  })
  const connection = connectDatabase(config.databaseUrl)

  const hasBuild = existsSync(webDirectory)

  if (!hasBuild) {
    logger.warn('no UI build found; serving the API only. In development, the Vite dev server serves the UI. To serve it from here, build the UI and restart', {
      directory: webDirectory,
    })
  }

  const invitations = createInvitationLookup(connection.db)
  const now = () => new Date()
  const auth = createAuth({ config: config.auth, db: connection.db, logger, invitations, now })
  const sessionAccess = { allowedDomains: config.auth.allowedDomains, isInvited: invitations.isInvited }
  const records = createRecordService({ db: connection.db, registry: instance.recordTypes, logger, now })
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
  const links = createLinkService({ db: connection.db, registry: instance.recordTypes, logger, now })
  const search = createSearchService({ db: connection.db, registry: instance.recordTypes, index: postgresSearchIndex(connection.db), records })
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
    activity: createActivityService({ db: connection.db, registry: instance.recordTypes, now }),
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
    recordTypes: instance.recordTypes,
    search,
    links,
    // The same services the routes use, so an extension reads and writes records as they do.
    extensions: startExtensions(instance.extensions, { db: connection.db, records, links, search, logger, now }),
    coverage: createCoverageService({ db: connection.db, registry: instance.recordTypes, now, limits: COVERAGE_LIMITS }),
    externalRefs: createExternalRefService({ db: connection.db, registry: instance.recordTypes, providers, records, logger, now }),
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
      registry: instance.recordTypes,
      store: createS3ObjectStore(config.storage),
      maxBytes: config.attachments.maxBytes,
      logger,
      now,
    }),
    attachmentMaxBytes: config.attachments.maxBytes,
    tags: createTagService({ db: connection.db, registry: instance.recordTypes, logger, now }),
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
      registry: instance.recordTypes,
      cipher,
      client: kelpieClient,
      logger,
      // Members are held in memory only, on the same monotonic clock as the contacts cache.
      membersCache: createKelpieMembersCache(() => performance.timeOrigin + performance.now()),
    }),
    handbook: createHandbookService({ db: connection.db, registry: instance.recordTypes, logger, now }),
    sections: instance.sections,
    rateLimits: {
      // A monotonic clock: a wall-clock jump forward, later corrected, cannot hold credentials in a future window.
      limiter: createCredentialLimiter({ limits: CREDENTIAL_RATE_LIMITS, now: () => performance.timeOrigin + performance.now() }),
      recordExceeded: databaseRateLimitRecorder(connection.db),
    },
    publicOrigin: config.auth.url,
    webDirectory: hasBuild ? webDirectory : null,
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
