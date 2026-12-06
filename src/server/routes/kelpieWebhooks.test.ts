import { createHmac, randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { DatabaseExecutor } from '../db/connection.ts'
import { kelpieWebhookDelivery } from '../db/schema/index.ts'
import { KELPIE_WEBHOOK_REFRESH_JOB } from '../jobs/kelpieWebhookRefresh.ts'
import type { JobSender } from '../jobs/jobSender.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { KELPIE_DELIVERY_MAX_AGE_MS } from '../kelpie/webhookSignature.ts'
import { kelpieWebhookPath } from '../services/kelpieConnections.ts'
import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, FAKE_WEBHOOK_SECRET, fakeKelpie, testKelpieService } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { KELPIE_WEBHOOK_MAX_BYTES } from './kelpieWebhooks.ts'

/** Receiving Kelpie webhook deliveries (VEL-562, ADR-0028). */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

interface SentJob {
  readonly name: string
  readonly data: object
}

/** A sender that records each job and writes nothing, so a test sees what a delivery queued. */
function recordingJobs(): JobSender & { readonly sent: SentJob[] } {
  const sent: SentJob[] = []

  return {
    sent,
    send: (_tx: DatabaseExecutor, name: string, data: object) => {
      sent.push({ name, data })
      return Promise.resolve()
    },
  }
}

interface World {
  readonly app: Hono
  readonly team: RecordTeam
  readonly jobs: ReturnType<typeof recordingJobs>
}

/** A workspace connected to a fake Kelpie, so its webhook is registered with the fake's secret. */
async function world(label: string, clock: () => Date = () => new Date()): Promise<World> {
  const team = await createRecordTeam(database.db, label)
  const connected = await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(team.owner, team.workspace.slug, {
    baseUrl: 'https://au.kelpiecrm.com',
    apiKey: 'kp_live_example_key_1234',
  })

  if (connected.kind !== 'ok' || connected.value.webhookStatus !== 'registered') {
    throw new Error(`The test workspace's webhook did not register: ${JSON.stringify(connected)}`)
  }

  const jobs = recordingJobs()
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes, undefined, undefined, undefined, undefined, jobs, clock)

  return { app, team, jobs }
}

function delivery(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: `evt_${randomUUID()}`,
    event: 'record.updated',
    created_at: new Date().toISOString(),
    workspace_id: FAKE_KELPIE_WORKSPACE.id,
    data: { object_type: 'company', record_id: 'cmp_1', changed_fields: ['name'] },
    ...overrides,
  })
}

function signatureOf(body: string, secret = FAKE_WEBHOOK_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

function post(app: Hono, workspaceId: string, body: string, signature: string | null = signatureOf(body)): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }

  if (signature !== null) {
    headers['kelpie-signature'] = signature
  }

  return Promise.resolve(app.request(kelpieWebhookPath(workspaceId), { method: 'POST', headers, body }))
}

async function deliveryRows(workspaceId: string, deliveryId: string) {
  return database.db
    .select()
    .from(kelpieWebhookDelivery)
    .where(and(eq(kelpieWebhookDelivery.workspaceId, workspaceId), eq(kelpieWebhookDelivery.deliveryId, deliveryId)))
}

describe('receiving a Kelpie webhook delivery', () => {
  it('answers 202 at once and queues one refresh of the item', async () => {
    const w = await world('hook-route-accept')
    const body = delivery()
    const response = await post(w.app, w.team.workspace.id, body)

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ accepted: true })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(w.jobs.sent).toEqual([
      { name: KELPIE_WEBHOOK_REFRESH_JOB, data: { workspaceId: w.team.workspace.id, objectType: 'company', externalId: 'cmp_1', source: FAKE_KELPIE_WORKSPACE.id } },
    ])
  })

  it('queues a deletion the same way, so the job marks the reference gone', async () => {
    const w = await world('hook-route-delete')
    const response = await post(w.app, w.team.workspace.id, delivery({ event: 'record.deleted', data: { object_type: 'deal', record_id: 'dl_9' } }))

    expect(response.status).toBe(202)
    expect(w.jobs.sent.map((job) => job.data)).toEqual([{ workspaceId: w.team.workspace.id, objectType: 'deal', externalId: 'dl_9', source: FAKE_KELPIE_WORKSPACE.id }])
  })

  it('accepts a repeat with 202 and queues nothing more', async () => {
    const w = await world('hook-route-repeat')
    const id = `evt_${randomUUID()}`
    const body = delivery({ id })

    expect((await post(w.app, w.team.workspace.id, body)).status).toBe(202)
    expect((await post(w.app, w.team.workspace.id, body)).status).toBe(202)

    expect(w.jobs.sent).toHaveLength(1)
    expect(await deliveryRows(w.team.workspace.id, id)).toHaveLength(1)
  })

  it('accepts an event about another kind of item, or a form, and queues nothing', async () => {
    const w = await world('hook-route-other')

    expect((await post(w.app, w.team.workspace.id, delivery({ data: { object_type: 'person', record_id: 'per_1' } }))).status).toBe(202)
    expect((await post(w.app, w.team.workspace.id, delivery({ event: 'form.submitted', data: { form_id: 'frm_1' } }))).status).toBe(202)
    expect(w.jobs.sent).toEqual([])
  })

  it('refuses an unsigned delivery, or one signed with another secret, with 401 and queues nothing', async () => {
    const w = await world('hook-route-unsigned')
    const body = delivery()

    const unsigned = await post(w.app, w.team.workspace.id, body, null)
    expect(unsigned.status).toBe(401)
    expect(await unsigned.json()).toEqual({ error: 'bad_signature' })

    expect((await post(w.app, w.team.workspace.id, body, signatureOf(body, 'whsec_wrong'))).status).toBe(401)
    expect(w.jobs.sent).toEqual([])
  })

  it('refuses a body changed after signing with 401', async () => {
    const w = await world('hook-route-tampered')
    const body = delivery()
    const tampered = body.replace('cmp_1', 'cmp_2')

    expect((await post(w.app, w.team.workspace.id, tampered, signatureOf(body))).status).toBe(401)
    expect(w.jobs.sent).toEqual([])
  })

  it('refuses a signed body that is not a delivery with 400', async () => {
    const w = await world('hook-route-malformed')
    const response = await post(w.app, w.team.workspace.id, JSON.stringify({ hello: 'world' }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'malformed' })
  })

  it('refuses a delivery older than five minutes with 400, by the route’s clock', async () => {
    const now = new Date()
    const w = await world('hook-route-stale', () => now)
    const response = await post(w.app, w.team.workspace.id, delivery({ created_at: new Date(now.getTime() - KELPIE_DELIVERY_MAX_AGE_MS - 1_000).toISOString() }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'stale' })
    expect(w.jobs.sent).toEqual([])
  })

  it('refuses a delivery about another Kelpie workspace with 400', async () => {
    const w = await world('hook-route-wrong-kelpie')
    const response = await post(w.app, w.team.workspace.id, delivery({ workspace_id: 'kws_someone_else' }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'wrong_workspace' })
  })

  it('answers 404 for a workspace with no registered webhook, and for one that does not exist', async () => {
    const w = await world('hook-route-missing')
    const other = await createRecordTeam(database.db, 'hook-route-missing-other')

    expect((await post(w.app, other.workspace.id, delivery())).status).toBe(404)
    expect((await post(w.app, randomUUID(), delivery())).status).toBe(404)
    expect(w.jobs.sent).toEqual([])
  })

  it('answers 404 once the workspace disconnects', async () => {
    const w = await world('hook-route-disconnected')
    await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).disconnect(w.team.owner, w.team.workspace.slug)

    expect((await post(w.app, w.team.workspace.id, delivery())).status).toBe(404)
  })

  it('refuses a body over the limit with 413', async () => {
    const w = await world('hook-route-large')
    const body = delivery({ padding: 'x'.repeat(KELPIE_WEBHOOK_MAX_BYTES) })

    expect((await post(w.app, w.team.workspace.id, body)).status).toBe(413)
    expect(w.jobs.sent).toEqual([])
  })

  it('needs no session and no origin header', async () => {
    const w = await world('hook-route-no-session')
    const body = delivery()
    const response = await w.app.request(kelpieWebhookPath(w.team.workspace.id), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'kelpie-signature': signatureOf(body), origin: 'https://kelpie.example' },
      body,
    })

    expect(response.status).toBe(202)
  })
})
