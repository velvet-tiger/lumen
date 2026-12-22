import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { createInvitation } from '../auth/invitations.ts'
import { auditEntry } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { lumenGuide } from '../mcp/lumenGuideText.ts'
import { MCP_PATH, MCP_REQUEST_TIMEOUT_MS, mcpRoutes } from '../mcp/mcpRoutes.ts'
import { defineMcpTool } from '../mcp/mcpServer.ts'
import { shippedMcpTools } from '../mcp/tools/shippedTools.ts'
import { createWorkspaceService } from '../services/workspaces.ts'
import { failAuditEntries } from '../testing/audit.ts'
import {
  createTestApp,
  createTestAuth,
  noContractingEntities,
  noCoverage,
  noOAuthConnections,
  noSearch,
  signInWithGoogle,
  testApiKeyService,
  testAuthConfig,
  testRateLimits,
  uniqueEmail,
  workspaceClaims,
} from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { testExternalRefService } from '../testing/kelpie.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { callTool, connectClient } from '../testing/oauth.ts'
import { createRecordTeam, testAttachmentService, testLinkService, testRecordService } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'
import { RATE_LIMIT_WINDOW_MS, createCredentialLimiter } from './credentialLimiter.ts'
import type { CredentialLimitTable } from './credentialLimiter.ts'
import type { RateLimiting } from './rateLimitRefusal.ts'

/**
 * Per-credential rate limits over HTTP against real Postgres (VEL-549): a
 * looping key is slowed down with 429 while other credentials carry on, one
 * audit entry per credential, limit and window, and the same limits on MCP.
 *
 * Every test here writes `rate_limit.exceeded` entries, and one makes them
 * fail on purpose. They share this file so they never run alongside each
 * other.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const SMALL_LIMITS: CredentialLimitTable = {
  api_key: { requests: 6, writes: 3 },
  account: { requests: 10, writes: 4 },
  oauth_grant: { requests: 6, writes: 3 },
}

/** A window boundary: a whole number of minutes since the epoch. */
const WINDOW_START = 30_000_000 * RATE_LIMIT_WINDOW_MS

function fakeClock(start: number = WINDOW_START) {
  let now = start

  return { now: () => now, advance: (ms: number) => (now += ms) }
}

const rateLimitedSchema = z.object({ error: z.literal('rate_limited'), retryAfterSeconds: z.number().int().positive() }).strict()

async function expectRateLimited(response: Response, retryAfterSeconds: number): Promise<void> {
  expect(response.status).toBe(429)
  expect(response.headers.get('retry-after')).toBe(String(retryAfterSeconds))
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(rateLimitedSchema.parse(await response.json())).toEqual({ error: 'rate_limited', retryAfterSeconds })
}

/** A person signed in through the real flow, as an editor of the team's workspace. */
async function editorWithSession(app: Hono, team: RecordTeam, label: string): Promise<SignedInPerson> {
  const person = await signInPerson(database.db, app, label)
  await addMembership(database.db, team.workspace.id, person.accountId, 'editor')

  return person
}

/** A new editor key belonging to `person`. */
async function keyOf(person: SignedInPerson, name: string): Promise<{ readonly id: string; readonly secret: string }> {
  const caller: Caller = { actor: { kind: 'account', account: { id: person.accountId, name: 'Test Person', email: person.email } }, surface: 'ui' }
  const created = await testApiKeyService(database.db).createMine(caller, { name, role: 'editor' })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return { id: created.value.key.id, secret: created.value.secret }
}

function bearer(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }
}

function pageBody(ownerId: string, title: string) {
  return { type: 'page', title, status: 'published', ownerId, body: `# ${title}`, fields: {}, classification: 'internal' }
}

function recordsPath(team: RecordTeam): string {
  return `/v1/workspaces/${team.workspace.slug}/records`
}

function writeWithKey(app: Hono, team: RecordTeam, secret: string, title: string): Promise<Response> {
  return Promise.resolve(app.request(recordsPath(team), { method: 'POST', headers: bearer(secret), body: JSON.stringify(pageBody(team.person.id, title)) }))
}

/**
 * A list of Pages only. The team's Person is a test type in its workspace
 * (ADR-0031), which this app's production registry cannot read.
 */
function pagesPath(team: RecordTeam): string {
  return `${recordsPath(team)}?type=page`
}

function readWithKey(app: Hono, team: RecordTeam, secret: string): Promise<Response> {
  return Promise.resolve(app.request(pagesPath(team), { headers: bearer(secret) }))
}

function exceededEntriesFor(credentialId: string) {
  return database.db
    .select()
    .from(auditEntry)
    .where(and(eq(auditEntry.action, 'rate_limit.exceeded'), eq(auditEntry.actorCredentialId, credentialId)))
    .orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

function exceededEntriesBy(accountId: string) {
  return database.db
    .select()
    .from(auditEntry)
    .where(and(eq(auditEntry.action, 'rate_limit.exceeded'), eq(auditEntry.actorAccountId, accountId)))
    .orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

function appWithLimits(rateLimits: RateLimiting, logger: Logger = silentLogger): Hono {
  return createTestApp(database.db, logger, testAuthConfig, FIXTURE_RECORD_TYPES, rateLimits)
}

describe('rate limits on /v1 (VEL-549)', () => {
  it('slows down a key that loops on writes, while the same person’s other key and session carry on', async () => {
    const clock = fakeClock()
    clock.advance(15_500)
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, clock.now))
    const team = await createRecordTeam(database.db, 'ratelooper')
    const person = await editorWithSession(app, team, 'ratelooper-person')
    const looping = await keyOf(person, 'Looping agent')
    const other = await keyOf(person, 'Other agent')

    for (let index = 0; index < 3; index += 1) {
      expect((await writeWithKey(app, team, looping.secret, `Write ${index}`)).status).toBe(201)
    }

    await expectRateLimited(await writeWithKey(app, team, looping.secret, 'One too many'), 45)

    // A different credential of the same person is counted on its own.
    expect((await writeWithKey(app, team, other.secret, 'From the other key')).status).toBe(201)
    const fromSession = await app.request(recordsPath(team), as(person, { method: 'POST', body: pageBody(team.person.id, 'From the browser') }))
    expect(fromSession.status).toBe(201)

    // The looping key may still read. Four requests so far, the refused write
    // among them, so two reads remain before its request limit.
    expect((await readWithKey(app, team, looping.secret)).status).toBe(200)
    expect((await readWithKey(app, team, looping.secret)).status).toBe(200)
    await expectRateLimited(await readWithKey(app, team, looping.secret), 45)

    // Over the request limit, a write is refused by that limit too.
    await expectRateLimited(await writeWithKey(app, team, looping.secret, 'Still too many'), 45)
  })

  it('records one audit entry per credential, per limit, per window', async () => {
    const clock = fakeClock()
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, clock.now))
    const team = await createRecordTeam(database.db, 'rateaudit')
    const person = await editorWithSession(app, team, 'rateaudit-person')
    const key = await keyOf(person, 'Audited agent')

    for (let index = 0; index < 5; index += 1) {
      await writeWithKey(app, team, key.secret, `Write ${index}`)
    }

    const afterWrites = await exceededEntriesFor(key.id)
    expect(afterWrites).toHaveLength(1)
    expect(afterWrites[0]).toMatchObject({
      actorKind: 'api_key',
      actorAccountId: person.accountId,
      actorCredentialId: key.id,
      surface: 'api',
      workspaceId: null,
      targetType: null,
      targetId: null,
      details: { limit: 'write' },
    })

    // Five requests so far. One more read, then three refused by the request limit.
    for (let index = 0; index < 4; index += 1) {
      await readWithKey(app, team, key.secret)
    }

    expect((await exceededEntriesFor(key.id)).map((entry) => entry.details)).toEqual([{ limit: 'write' }, { limit: 'request' }])

    clock.advance(RATE_LIMIT_WINDOW_MS)

    for (let index = 0; index < 5; index += 1) {
      await writeWithKey(app, team, key.secret, `Next window ${index}`)
    }

    expect((await exceededEntriesFor(key.id)).map((entry) => entry.details)).toEqual([{ limit: 'write' }, { limit: 'request' }, { limit: 'write' }])
  })

  it('refuses a signed-in person over their limit, on the ui surface, across their requests', async () => {
    const clock = fakeClock()
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, clock.now))
    const team = await createRecordTeam(database.db, 'ratesession')
    // Signing in reads /v1/session once, which counts.
    const person = await editorWithSession(app, team, 'ratesession-person')

    const statuses: number[] = []

    for (let index = 0; index < 10; index += 1) {
      statuses.push((await app.request(pagesPath(team), as(person))).status)
    }

    expect(statuses.slice(0, 9).every((status) => status === 200)).toBe(true)
    await expectRateLimited(await app.request(pagesPath(team), as(person)), 60)
    expect(statuses[9]).toBe(429)
    // Routes only a person reaches are guarded the same way.
    expect((await app.request('/v1/session', as(person))).status).toBe(429)

    const entries = await exceededEntriesBy(person.accountId)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actorKind: 'account', actorCredentialId: null, actorEmail: person.email, surface: 'ui', details: { limit: 'request' } })
  })

  it('logs every refusal with ids only, and still answers 429 when the audit entry cannot be written', async () => {
    const { logger, lines } = createRecordingLogger()
    const clock = fakeClock()
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, clock.now), logger)
    const team = await createRecordTeam(database.db, 'ratefails')
    const person = await editorWithSession(app, team, 'ratefails-person')
    const key = await keyOf(person, 'Failing audit')
    const restore = await failAuditEntries(database.db, { action: 'rate_limit.exceeded' })

    try {
      for (let index = 0; index < 3; index += 1) {
        await writeWithKey(app, team, key.secret, `Write ${index}`)
      }

      await expectRateLimited(await writeWithKey(app, team, key.secret, 'Refused'), 60)
      await expectRateLimited(await writeWithKey(app, team, key.secret, 'Refused again'), 60)
    } finally {
      await restore()
    }

    expect(await exceededEntriesFor(key.id)).toHaveLength(0)

    const parsed = lines.map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)))
    const refusals = parsed.filter((line) => line['message'] === 'rate limit exceeded')
    // The first refusal of the window is a warning; later ones are debug, so a
    // client ignoring 429 cannot flood the log.
    expect(refusals.map((line) => line['level'])).toEqual(['warn', 'debug'])
    expect(refusals[1]).toMatchObject({ credential_id: key.id, limit: 'write' })
    expect(refusals[0]).toMatchObject({
      level: 'warn',
      credential_kind: 'api_key',
      credential_id: key.id,
      account_id: person.accountId,
      surface: 'api',
      limit: 'write',
      retry_after_seconds: 60,
    })
    expect(parsed.filter((line) => line['message'] === 'rate limit audit entry not written')).toHaveLength(1)
    expect(lines.join('\n')).not.toContain(person.email)
  })

  it('does not count a signed-in person’s requests to /healthz or to Better Auth’s own paths', async () => {
    const clock = fakeClock()
    const limits: CredentialLimitTable = { ...SMALL_LIMITS, account: { requests: 2, writes: 2 } }
    const app = appWithLimits(testRateLimits(database.db, limits, clock.now))
    const email = uniqueEmail('rateuncounted')
    await createInvitation(database.db, { email, invitedBy: null })
    const claims = workspaceClaims(email)

    // Sign-in runs on Better Auth's paths, several requests each time.
    const attempt = await signInWithGoogle(app, claims)
    const cookie = attempt.jar.header()

    for (let index = 0; index < 10; index += 1) {
      expect((await app.request('/healthz', { headers: { cookie } })).status).toBe(200)
      expect((await app.request('/v1/auth/get-session', { headers: { cookie } })).status).toBe(200)
    }

    // The account's whole budget of two is still there.
    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(200)
    expect((await app.request('/v1/session', { headers: { cookie } })).status).toBe(200)
    await expectRateLimited(await app.request('/v1/session', { headers: { cookie } }), 60)
  })

  it('counts two sessions of the same person as one credential', async () => {
    const clock = fakeClock()
    const limits: CredentialLimitTable = { ...SMALL_LIMITS, account: { requests: 4, writes: 4 } }
    const app = appWithLimits(testRateLimits(database.db, limits, clock.now))
    const email = uniqueEmail('ratetwosessions')
    await createInvitation(database.db, { email, invitedBy: null })
    const claims = workspaceClaims(email)
    const laptop = (await signInWithGoogle(app, claims)).jar.header()
    const phone = (await signInWithGoogle(app, claims)).jar.header()
    expect(laptop).not.toBe(phone)

    expect((await app.request('/v1/session', { headers: { cookie: laptop } })).status).toBe(200)
    expect((await app.request('/v1/session', { headers: { cookie: phone } })).status).toBe(200)
    expect((await app.request('/v1/session', { headers: { cookie: laptop } })).status).toBe(200)
    expect((await app.request('/v1/session', { headers: { cookie: phone } })).status).toBe(200)
    await expectRateLimited(await app.request('/v1/session', { headers: { cookie: laptop } }), 60)
    await expectRateLimited(await app.request('/v1/session', { headers: { cookie: phone } }), 60)
  })

  it('counts a request once when several route groups guard its path', async () => {
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now))
    const team = await createRecordTeam(database.db, 'rateonce')
    const person = await editorWithSession(app, team, 'rateonce-person')
    const key = await keyOf(person, 'Guarded twice')
    // The record routes (records/*) and the link routes both guard a record's links.
    const linksPath = `${recordsPath(team)}/00000000-0000-4000-8000-000000000000/links`

    for (let index = 0; index < 6; index += 1) {
      expect((await app.request(linksPath, { headers: bearer(key.secret) })).status).not.toBe(429)
    }

    await expectRateLimited(await app.request(linksPath, { headers: bearer(key.secret) }), 60)
  })

  it('does not count a cookie change from another origin, which is refused 403', async () => {
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now))
    const team = await createRecordTeam(database.db, 'rateorigin')
    const person = await editorWithSession(app, team, 'rateorigin-person')
    const foreign = { ...as(person, { method: 'POST', body: pageBody(team.person.id, 'From elsewhere') }) }
    const headers = new Headers(foreign.headers)
    headers.set('origin', 'https://elsewhere.example')

    // Past both the write limit (4) and the request limit (10).
    for (let index = 0; index < 12; index += 1) {
      const response = await app.request(recordsPath(team), { ...foreign, headers })
      expect(response.status, `attempt ${index}`).toBe(403)
      expect(await response.json()).toEqual({ error: 'forbidden_origin' })
    }

    const sameOrigin = await app.request(recordsPath(team), as(person, { method: 'POST', body: pageBody(team.person.id, 'From Lumen') }))
    expect(sameOrigin.status).toBe(201)
    expect(await exceededEntriesBy(person.accountId)).toHaveLength(0)
  })

  it('still answers 429 when the audit write fails with an error that is not a query error', async () => {
    const { logger, lines } = createRecordingLogger()
    const rateLimits: RateLimiting = {
      limiter: createCredentialLimiter({ limits: SMALL_LIMITS, now: fakeClock().now }),
      recordExceeded: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
    }
    const app = appWithLimits(rateLimits, logger)
    const team = await createRecordTeam(database.db, 'rateconnect')
    const person = await editorWithSession(app, team, 'rateconnect-person')
    const key = await keyOf(person, 'Connection lost')

    for (let index = 0; index < 3; index += 1) {
      expect((await writeWithKey(app, team, key.secret, `Write ${index}`)).status).toBe(201)
    }

    await expectRateLimited(await writeWithKey(app, team, key.secret, 'Refused'), 60)

    const failures = lines
      .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)))
      .filter((line) => line['message'] === 'rate limit audit entry not written')
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ level: 'error', credential_id: key.id, error: expect.stringContaining('ECONNREFUSED') })
  })
})

describe('rate limits on /mcp (VEL-549)', () => {
  function mcpHeaders(secret: string): Record<string, string> {
    return { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${secret}` }
  }

  let nextId = 1

  function toolCall(name: string): string {
    return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: {} } })
  }

  function listTools(): string {
    return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} })
  }

  const writeTool = defineMcpTool({
    name: 'test_write',
    scope: 'global',
    title: 'Test write',
    description: 'A tool for tests that would change something.',
    inputShape: {},
    readOnly: false,
    run: () => Promise.resolve({ kind: 'ok', value: {} }),
  })

  const readTool = defineMcpTool({
    name: 'test_read',
    scope: 'global',
    title: 'Test read',
    description: 'A tool for tests that changes nothing.',
    inputShape: {},
    readOnly: true,
    run: () => Promise.resolve({ kind: 'ok', value: {} }),
  })

  function mcpApp(rateLimits: RateLimiting, logger: Logger = silentLogger, tools: 'test' | 'shipped' = 'test'): Hono {
    const workspaces = createWorkspaceService({
      db: database.db,
      changes: createTestAuth(database.db, silentLogger).workspaces,
      logger: silentLogger,
      allowedDomains: testAuthConfig.allowedDomains,
      now: () => new Date(),
    })
    const app = new Hono()
    app.route(
      '/',
      mcpRoutes({
        logger,
        apiKeys: testApiKeyService(database.db),
        oauthConnections: noOAuthConnections,
        workspaces,
        tools:
          tools === 'test'
            ? [writeTool, readTool]
            : shippedMcpTools({ workspaces, registry: FIXTURE_RECORD_TYPES, records: testRecordService(database.db), links: testLinkService(database.db), search: noSearch, attachments: testAttachmentService(database.db), contractingEntities: noContractingEntities, coverage: noCoverage, externalRefs: testExternalRefService(database.db, FIXTURE_RECORD_TYPES, testRecordService(database.db)) }),
        guide: lumenGuide([]),
        publicOrigin: testAuthConfig.url,
        requestTimeoutMs: MCP_REQUEST_TIMEOUT_MS,
        rateLimits,
      }),
    )

    return app
  }

  function post(app: Hono, secret: string, body: string): Promise<Response> {
    return Promise.resolve(app.request(MCP_PATH, { method: 'POST', headers: mcpHeaders(secret), body }))
  }

  async function mcpKey(label: string) {
    const signInApp = createTestApp(database.db, silentLogger)
    const team = await createRecordTeam(database.db, label)
    const person = await editorWithSession(signInApp, team, `${label}-person`)

    return { person, key: await keyOf(person, `${label} key`) }
  }

  it('refuses a key over its request limit with 429 before reading the body', async () => {
    const app = mcpApp(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now))
    const { key } = await mcpKey('mcprequests')

    for (let index = 0; index < 6; index += 1) {
      expect((await post(app, key.secret, listTools())).status).toBe(200)
    }

    await expectRateLimited(await post(app, key.secret, 'not even JSON'), 60)

    const entries = await exceededEntriesFor(key.id)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ surface: 'mcp', details: { limit: 'request' } })
  })

  it('counts calls to the shipped write tools against the write limit, and calls to the read tools only as requests (VEL-545)', async () => {
    const app = mcpApp(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now), silentLogger, 'shipped')
    const { key } = await mcpKey('mcpshippedwrites')

    // Refused by the SDK for their arguments, but counted first, before the server is built.
    for (const tool of ['record_create', 'record_update', 'record_archive']) {
      expect((await post(app, key.secret, toolCall(tool))).status).toBe(200)
    }

    await expectRateLimited(await post(app, key.secret, toolCall('link_create')), 60)
    expect((await post(app, key.secret, toolCall('record_get'))).status).toBe(200)

    const entries = await exceededEntriesFor(key.id)
    expect(entries.map((entry) => entry.details)).toEqual([{ limit: 'write' }])
  })

  it('counts a call to a tool that is not read-only against the write limit, and logs it as rate_limited', async () => {
    const { logger, lines } = createRecordingLogger()
    const app = mcpApp(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now), logger)
    const { key } = await mcpKey('mcpwrites')

    for (let index = 0; index < 3; index += 1) {
      expect((await post(app, key.secret, toolCall('test_write'))).status).toBe(200)
    }

    await expectRateLimited(await post(app, key.secret, toolCall('test_write')), 60)

    // Reads, and calls to tools nobody knows, count only as requests.
    expect((await post(app, key.secret, toolCall('test_read'))).status).toBe(200)
    expect((await post(app, key.secret, toolCall('no_such_tool'))).status).toBe(200)
    await expectRateLimited(await post(app, key.secret, toolCall('test_read')), 60)

    const entries = await exceededEntriesFor(key.id)
    expect(entries.map((entry) => entry.details)).toEqual([{ limit: 'write' }, { limit: 'request' }])

    const callLines = lines.filter((line) => line.includes('"mcp tool call"')).map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)))
    expect(callLines.map((line) => [line['tool'], line['outcome']])).toEqual([
      ['test_write', 'ok'],
      ['test_write', 'ok'],
      ['test_write', 'ok'],
      ['test_write', 'rate_limited'],
      ['test_read', 'ok'],
      ['no_such_tool', 'unknown_tool'],
    ])
  })
})

describe('rate limits on an extension’s routes and tools (VEL-762)', () => {
  const path = (team: RecordTeam) => `/v1/ext/bookings/workspaces/${team.workspace.slug}/bookings`
  const booking = (label: string) => ({ label, places: 1 })

  it('counts a write against the write limit and a read against the request limit, for a key and for a session', async () => {
    const app = appWithLimits(testRateLimits(database.db, SMALL_LIMITS, fakeClock().now))
    const team = await createRecordTeam(database.db, 'rateext')
    const person = await editorWithSession(app, team, 'rateext-person')
    const { secret } = await keyOf(person, 'Extension agent')
    const add = (label: string) => app.request(path(team), { method: 'POST', headers: bearer(secret), body: JSON.stringify(booking(label)) })

    for (const label of ['One', 'Two', 'Three']) {
      expect((await add(label)).status).toBe(200)
    }

    await expectRateLimited(await add('Four'), 60)
    expect((await app.request(path(team), { headers: bearer(secret) })).status).toBe(200)
    expect((await app.request(path(team), { headers: bearer(secret) })).status).toBe(200)
    await expectRateLimited(await app.request(path(team), { headers: bearer(secret) }), 60)

    for (const label of ['Five', 'Six', 'Seven', 'Eight']) {
      expect((await app.request(path(team), as(person, { method: 'POST', body: booking(label) }))).status).toBe(200)
    }

    await expectRateLimited(await app.request(path(team), as(person, { method: 'POST', body: booking('Nine') })), 60)
  })

  it('counts a write tool against the write limit of a key and of a connection, and a read tool against neither’s', async () => {
    const app = appWithLimits(testRateLimits(database.db, { ...SMALL_LIMITS, account: { requests: 100, writes: 100 } }, fakeClock().now))
    const team = await createRecordTeam(database.db, 'rateextmcp')
    const person = await editorWithSession(app, team, 'rateextmcp-person')
    const { secret } = await keyOf(person, 'Extension agent')
    const { tokens } = await connectClient(app, person, { workspaceIds: [team.workspace.id], access: 'write' })

    for (const [name, token] of [['key', secret], ['connection', tokens.access_token]] as const) {
      const args = { workspace_id: team.workspace.id, change_summary: 'Booked', sources: ['TICKET-1'] }
      const add = (label: string) => callTool(app, token, 'ext_bookings_add', { ...args, ...booking(`${name} ${label}`) })

      for (const label of ['One', 'Two', 'Three']) {
        expect((await add(label)).status, name).toBe(200)
      }

      expect((await add('Four')).status, name).toBe(429)
      expect((await callTool(app, token, 'ext_bookings_list', { workspace_id: team.workspace.id })).status, name).toBe(200)
    }
  })
})
