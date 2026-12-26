import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApp } from './app.ts'
import type { DatabaseProbe } from './services/health.ts'
import { TEST_CLIENT_IP_SOURCE, noActivityFeed, noAuditLog, noLinks, noCoverage, noExternalRefs, noSearch, noPlatformAdmins, noRecords, noRecordTypes, noSessionAccess, noHandbook, noAttachments, instanceRail, noTags, noContractingEntities, noKelpie, noKelpieMembers, noKelpieWebhooks, noWorkspaces, noApiKeys, noOAuthConnections, noRateLimits, signedOutAuthenticator, testAuthConfig } from './testing/auth.ts'
import { silentLogger } from './testing/logger.ts'
import { WebBundleError } from './webBundle.ts'

// These tests cover routing, not the database, so the probe always answers.
const healthyProbe: DatabaseProbe = { ping: async () => undefined }

let bundle: string

beforeAll(() => {
  bundle = mkdtempSync(join(tmpdir(), 'lumen-web-'))
  mkdirSync(join(bundle, 'assets'))
  writeFileSync(join(bundle, 'index.html'), '<!doctype html><title>Lumen shell</title>')
  writeFileSync(join(bundle, 'assets', 'app.js'), 'console.log("app")')
  // What a directory that is an app's root, not its build, would hold.
  writeFileSync(join(bundle, '.env'), 'HIDDEN=1')
  mkdirSync(join(bundle, '.git'))
  writeFileSync(join(bundle, '.git', 'config'), 'hidden')
  writeFileSync(join(bundle, 'assets', '.hidden'), 'hidden')
})

afterAll(() => {
  rmSync(bundle, { recursive: true, force: true })
})

function app() {
  return createApp({ logger: silentLogger, probe: healthyProbe, auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: bundle })
}

describe('serving the built UI', () => {
  it('serves files from the bundle', async () => {
    const response = await app().request('/assets/app.js')

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('console.log')
  })

  it('serves the app shell for a client-side route', async () => {
    const response = await app().request('/handbook/some/page')

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Lumen shell')
  })

  it('refuses to let another site frame a page, the consent page included (VEL-550)', async () => {
    const response = await app().request('/connect?client_id=x')

    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
  })

  it('answers a JSON 404, not the shell, under an API prefix', async () => {
    for (const path of ['/v1/nothing', '/mcp/nothing', '/.well-known/nothing']) {
      const response = await app().request(path)

      expect(response.status, path).toBe(404)
      expect(await response.json(), path).toEqual({ error: 'not_found' })
    }
  })

  it.each(['/.env', '/%2eenv', '/.git/config', '/assets/.hidden', '/assets%2F.hidden', '/assets%5C.hidden', '/.nothing'])('answers a JSON 404 for the hidden path %s', async (path) => {
    const response = await app().request(path)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })

  it('still serves the app shell for a path with a dot inside a segment, or with malformed encoding', async () => {
    for (const path of ['/handbook/v1.2', '/handbook/%E0%A4%A']) {
      expect((await app().request(path)).status, path).toBe(200)
    }
  })

  it('still answers the health check', async () => {
    const response = await app().request('/healthz')

    expect(response.status).toBe(200)
  })

  it('refuses to start without a build', () => {
    const empty = mkdtempSync(join(tmpdir(), 'lumen-empty-'))

    try {
      expect(() => createApp({ logger: silentLogger, probe: healthyProbe, auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: empty })).toThrow(WebBundleError)
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('without a UI bundle', () => {
  it('answers a JSON 404 for any unknown path', async () => {
    const response = await createApp({ logger: silentLogger, probe: healthyProbe, auth: signedOutAuthenticator, sessionAccess: noSessionAccess, workspaces: noWorkspaces, audit: noAuditLog, activity: noActivityFeed, admin: noPlatformAdmins, contractingEntities: noContractingEntities, records: noRecords, recordTypes: noRecordTypes, links: noLinks, coverage: noCoverage, externalRefs: noExternalRefs, search: noSearch, extensions: [], tags: noTags, kelpie: noKelpie, kelpieMembers: noKelpieMembers, kelpieWebhooks: noKelpieWebhooks, handbook: noHandbook, attachments: noAttachments, attachmentMaxBytes: 1, ...instanceRail, apiKeys: noApiKeys, oauthConnections: noOAuthConnections, rateLimits: noRateLimits, publicOrigin: testAuthConfig.url, clientIpSource: TEST_CLIENT_IP_SOURCE, webDirectory: null }).request('/')

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })
})
