import { randomUUID } from 'node:crypto'

import { eq, inArray } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { OAUTH_REFRESH_TOKEN_PREFIX, oauthTokenHash } from '../auth/oauthProviderPlugin.ts'
import { oauthClient, oauthRefreshToken, user } from '../db/schema/index.ts'
import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import { createTestApp, noExternalRefs } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { callTool, connectClient, TEST_MCP_RESOURCE, tokenRequest } from '../testing/oauth.ts'
import { recordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import { registerJob, startJobQueue } from './queue.ts'
import { jobDefinitions } from './definitions.ts'
import { purgeExpiredRefreshReplays, REFRESH_REPLAY_CLOCK_MARGIN_MS, REFRESH_REPLAY_PURGE_JOB, refreshReplayPurgeJob } from './refreshReplayPurge.ts'

/** The job that clears the OAuth plugin's stored refresh answers after their replay window (VEL-550, ADR-0019). */

let database: TestDatabase
let boss: PgBoss

beforeAll(async () => {
  database = await connectTestDatabase()
  boss = await startJobQueue({ databaseUrl: database.url, logger: silentLogger, maintenance: false })
})

afterAll(async () => {
  await boss.stop({ graceful: false, close: true })
  await database.close()
})

describe('purging expired refresh replays', () => {
  it('clears answers whose window has passed, and leaves ones still in their window', async () => {
    const accountId = randomUUID()
    const clientId = `replay-${randomUUID()}`
    const now = new Date()
    await database.db.insert(user).values({ id: accountId, name: 'Replay', email: `${accountId}@example.com` })
    await database.db.insert(oauthClient).values({ id: clientId, clientId, redirectUris: ['http://127.0.0.1:1/cb'] })
    const row = (id: string, windowEnds: Date) => ({
      id,
      token: id,
      clientId,
      userId: accountId,
      scopes: ['lumen:read'],
      revoked: now,
      rotatedAt: now,
      rotationReplayResponse: 'encrypted-answer',
      rotationReplayExpiresAt: windowEnds,
    })
    const expired = `expired-${randomUUID()}`
    // Past its window by less than the clock margin: the web process may still count it as inside.
    const margin = `margin-${randomUUID()}`
    const open = `open-${randomUUID()}`
    await database.db
      .insert(oauthRefreshToken)
      .values([row(expired, new Date(now.getTime() - REFRESH_REPLAY_CLOCK_MARGIN_MS - 1000)), row(margin, new Date(now.getTime() - 1000)), row(open, new Date(now.getTime() + 30_000))])

    expect(await purgeExpiredRefreshReplays({ db: database.db, logger: silentLogger, now: () => now })).toBeGreaterThanOrEqual(1)

    const rows = await database.db
      .select({ id: oauthRefreshToken.id, response: oauthRefreshToken.rotationReplayResponse, expiresAt: oauthRefreshToken.rotationReplayExpiresAt, revoked: oauthRefreshToken.revoked })
      .from(oauthRefreshToken)
      .where(inArray(oauthRefreshToken.id, [expired, margin, open]))
    const byId = new Map(rows.map((entry) => [entry.id, entry]))
    expect(byId.get(expired)).toMatchObject({ response: null, expiresAt: null, revoked: now })
    expect(byId.get(margin)).toMatchObject({ response: 'encrypted-answer' })
    expect(byId.get(open)).toMatchObject({ response: 'encrypted-answer' })

    // Again: the expired row stays cleared, and the others stay as they were.
    await purgeExpiredRefreshReplays({ db: database.db, logger: silentLogger, now: () => now })
    const again = new Map(
      (await database.db.select({ id: oauthRefreshToken.id, response: oauthRefreshToken.rotationReplayResponse }).from(oauthRefreshToken).where(inArray(oauthRefreshToken.id, [expired, margin, open]))).map(
        (entry) => [entry.id, entry.response],
      ),
    )
    expect(again.get(expired)).toBeNull()
    expect(again.get(margin)).toBe('encrypted-answer')
    expect(again.get(open)).toBe('encrypted-answer')
  })

  it('leaves reuse after the window ending the connection’s family, once the answer is cleared', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'replay-purge')
    const workspace = await createTestWorkspace(database.db, 'replay-purge')
    const owner = await recordCaller(database.db, 'replay-purge-owner')
    await addMembership(database.db, workspace.id, owner.actor.account.id, 'owner')
    await addMembership(database.db, workspace.id, person.accountId, 'editor')
    const a = await connectClient(app, person, { workspaceIds: [workspace.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [workspace.id], access: 'read' }, a.clientId)
    const oldRefresh = a.tokens.refresh_token ?? ''
    const oldRow = eq(oauthRefreshToken.token, oauthTokenHash(oldRefresh.slice(OAUTH_REFRESH_TOKEN_PREFIX.length)))

    const rotated = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: a.clientId, resource: TEST_MCP_RESOURCE })
    expect(rotated.status).toBe(200)
    const aNext = z.object({ access_token: z.string(), refresh_token: z.string() }).parse(await rotated.json())
    expect((await database.db.select({ response: oauthRefreshToken.rotationReplayResponse }).from(oauthRefreshToken).where(oldRow))[0]?.response).not.toBeNull()

    // The window passes, and the job clears the stored answer.
    await database.db.update(oauthRefreshToken).set({ rotationReplayExpiresAt: new Date(Date.now() - REFRESH_REPLAY_CLOCK_MARGIN_MS - 1000) }).where(oldRow)
    await purgeExpiredRefreshReplays({ db: database.db, logger: silentLogger, now: () => new Date() })
    expect((await database.db.select({ response: oauthRefreshToken.rotationReplayResponse }).from(oauthRefreshToken).where(oldRow))[0]?.response).toBeNull()

    const reused = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: a.clientId, resource: TEST_MCP_RESOURCE })

    expect(reused.status).toBe(400)
    // A's rotated tokens end. B, another approval of the same client, keeps working (VEL-582).
    expect((await callTool(app, aNext.access_token, 'workspaces_list')).status).toBe(401)
    expect((await callTool(app, b.tokens.access_token, 'workspaces_list')).status).toBe(200)
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: b.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).status).toBe(200)
  })

  it('is one of the jobs the worker runs, with the other five', () => {
    const names = jobDefinitions({ db: database.db, logger: silentLogger, now: () => new Date(), store: createMemoryObjectStore(), externalRefs: noExternalRefs }).map((job) => job.name)

    expect(names.sort()).toEqual(
      ['attachment.orphan_sweep', 'idempotency.purge', 'oauth.client_purge', 'kelpie.webhook_refresh', 'kelpie.webhook_delivery_purge', REFRESH_REPLAY_PURGE_JOB].sort(),
    )
  })

  it('is scheduled every minute when the worker registers it', async () => {
    await registerJob(boss, refreshReplayPurgeJob({ db: database.db, logger: silentLogger, now: () => new Date() }), { pollingIntervalSeconds: 0.5 })

    expect((await boss.getSchedules(REFRESH_REPLAY_PURGE_JOB)).map((schedule) => [schedule.name, schedule.cron])).toEqual([[REFRESH_REPLAY_PURGE_JOB, '* * * * *']])
  })
})
