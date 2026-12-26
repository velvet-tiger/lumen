import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApp } from '../app.ts'
import { connectDatabase } from '../db/connection.ts'
import { createDatabaseProbe } from '../db/probe.ts'
import { TEST_CLIENT_IP_SOURCE, noActivityFeed, noAuditLog, noLinks, noCoverage, noExternalRefs, noSearch, noPlatformAdmins, noRecords, noRecordTypes, noSessionAccess, noHandbook, noAttachments, instanceRail, noTags, noContractingEntities, noKelpie, noKelpieMembers, noKelpieWebhooks, noWorkspaces, noApiKeys, noOAuthConnections, noRateLimits, signedOutAuthenticator, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

describe('GET /healthz', () => {
  it('answers 200 when the database answers', async () => {
    const app = createApp({ logger: silentLogger, probe: createDatabaseProbe(database.db), auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: null })

    const response = await app.request('/healthz')

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: 'ok', database: 'ok' })
  })

  it('answers 503 and logs the cause when the database is unreachable', async () => {
    // Port 1 on localhost refuses connections, so this fails fast and for real.
    const unreachable = connectDatabase('postgres://lumen:lumen@127.0.0.1:1/lumen_test', { connectTimeoutSeconds: 1 })
    const { logger, lines } = createRecordingLogger()
    const app = createApp({ logger, probe: createDatabaseProbe(unreachable.db), auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: null })

    try {
      const response = await app.request('/healthz')

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ status: 'degraded', database: 'unavailable' })
      expect(lines.some((line) => line.includes('database unavailable'))).toBe(true)
    } finally {
      await unreachable.close()
    }
  })

  it('answers 503 when the database does not answer in time', async () => {
    const hanging = { ping: () => new Promise<void>(() => undefined) }
    const app = createApp({ logger: silentLogger, probe: hanging, auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: null })

    const response = await app.request('/healthz')

    expect(response.status).toBe(503)
  })
})
