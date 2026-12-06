import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { createKelpieClient, KELPIE_FAILURE_MESSAGES, KELPIE_WEBHOOK_EVENTS } from '../kelpie/kelpieClient.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_WEBHOOK_SECRET, fakeKelpie, testKelpieService, TEST_PUBLIC_ORIGIN, TEST_SECRET_ENCRYPTION_KEY } from '../testing/kelpie.ts'
import type { FakeKelpie } from '../testing/kelpie.ts'
import { createRecordTeam } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { kelpieWebhookSecretContext, kelpieWebhookUrl } from './kelpieConnections.ts'
import type { KelpieConnectionView, KelpieOutcome } from './kelpieConnections.ts'

/**
 * Lumen registers its own webhook in the Kelpie workspace a working key
 * reaches, and removes it when the key goes (VEL-562, ADR-0028).
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const KEY = 'kp_live_example_key_1234'
const OTHER_KEY = 'kp_live_second_key_5678'
const ADDRESS = 'https://au.kelpiecrm.com'

function serviceWith(fake: FakeKelpie) {
  return testKelpieService(database.db, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))
}

function valueOf(outcome: KelpieOutcome<KelpieConnectionView>): KelpieConnectionView {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

async function storedRow(workspaceId: string) {
  const [row] = await database.db.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, workspaceId))

  return row
}

async function webhookAudit(workspaceId: string) {
  const entries = await auditEntriesAbout(database.db, workspaceId)

  return entries.filter((entry) => entry.action.startsWith('kelpie_connection.webhook_'))
}

async function connect(team: RecordTeam, fake: FakeKelpie, apiKey = KEY): Promise<KelpieConnectionView> {
  return valueOf(await serviceWith(fake).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey }))
}

describe('registering Lumen’s webhook in Kelpie', () => {
  it('registers one webhook at the workspace’s address for record events once the key works, and keeps its secret sealed', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-register')
    const fake = fakeKelpie()
    const view = await connect(team, fake)

    expect(view).toMatchObject({ status: 'working', webhookStatus: 'registered', webhookFailure: null })
    expect(fake.webhooks).toEqual([{ id: 'whk_fake_1', url: kelpieWebhookUrl(TEST_PUBLIC_ORIGIN, team.workspace.id), events: [...KELPIE_WEBHOOK_EVENTS] }])

    const row = await storedRow(team.workspace.id)
    expect(row?.kelpieWebhookId).toBe('whk_fake_1')
    expect(row?.sealedWebhookSecret).not.toBeNull()
    expect(row?.sealedWebhookSecret).not.toContain(FAKE_WEBHOOK_SECRET)
    expect(createSecretCipher(TEST_SECRET_ENCRYPTION_KEY).open(row?.sealedWebhookSecret ?? '', kelpieWebhookSecretContext(team.workspace.id))).toBe(FAKE_WEBHOOK_SECRET)
  })

  it('audits the registration with the Kelpie webhook id only', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-audit')
    await connect(team, fakeKelpie())

    const entries = await webhookAudit(team.workspace.id)
    expect(entries.map((entry) => entry.action)).toEqual(['kelpie_connection.webhook_registered'])
    expect(entries[0]?.details).toEqual({ kelpieWebhookId: 'whk_fake_1' })
  })

  it('never puts the webhook secret in an answer or an audit entry', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-secret')
    const view = await connect(team, fakeKelpie())

    expect(JSON.stringify(view)).not.toContain(FAKE_WEBHOOK_SECRET)
    expect(JSON.stringify(await auditEntriesAbout(database.db, team.workspace.id))).not.toContain(FAKE_WEBHOOK_SECRET)
  })

  it('deletes a webhook already at Lumen’s address before it registers, and leaves other webhooks alone', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-orphan')
    const url = kelpieWebhookUrl(TEST_PUBLIC_ORIGIN, team.workspace.id)
    const fake = fakeKelpie({
      webhooks: [
        { id: 'whk_orphan', url },
        { id: 'whk_other', url: 'https://example.com/hooks' },
      ],
    })

    await connect(team, fake)

    expect(fake.webhooks.map((webhook) => webhook.id)).toEqual(['whk_other', 'whk_fake_1'])
  })

  it('does not register again when a Test finds the webhook already registered', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-test-again')
    const fake = fakeKelpie()
    await connect(team, fake)

    const view = valueOf(await serviceWith(fake).test(team.owner, team.workspace.slug))

    expect(view.webhookStatus).toBe('registered')
    expect(fake.webhooks).toHaveLength(1)
    expect((await webhookAudit(team.workspace.id)).map((entry) => entry.action)).toEqual(['kelpie_connection.webhook_registered'])
  })

  it('shows the webhook failing for a key without webhooks:write, while the key still works for reads', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-scope')
    const view = await connect(team, fakeKelpie({ webhooksStatus: 403 }))

    expect(view).toMatchObject({ status: 'working', lastError: null, webhookStatus: 'failing', webhookFailure: KELPIE_FAILURE_MESSAGES.missing_scope })
    expect((await storedRow(team.workspace.id))?.sealedWebhookSecret).toBeNull()
    expect(await webhookAudit(team.workspace.id)).toEqual([])
  })

  it('shows the webhook failing when Kelpie refuses the registration', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-refused')
    const view = await connect(team, fakeKelpie({ createWebhookStatus: 409 }))

    expect(view).toMatchObject({ status: 'working', webhookStatus: 'failing', webhookFailure: KELPIE_FAILURE_MESSAGES.webhook_refused })
  })

  it('registers on the next Test once the key gains the scope', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-retry')
    await connect(team, fakeKelpie({ webhooksStatus: 403 }))

    const fake = fakeKelpie()
    const view = valueOf(await serviceWith(fake).test(team.owner, team.workspace.slug))

    expect(view).toMatchObject({ webhookStatus: 'registered', webhookFailure: null })
    expect(fake.webhooks).toHaveLength(1)
  })

  it('registers nothing for a key Kelpie refuses', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-bad-key')
    const fake = fakeKelpie({ mcpStatus: 401 })
    const view = await connect(team, fake)

    expect(view).toMatchObject({ status: 'failing', webhookStatus: 'none', webhookFailure: null })
    expect(fake.webhooks).toEqual([])
  })
})

describe('removing Lumen’s webhook from Kelpie', () => {
  it('deletes the webhook in Kelpie on disconnect, clears it, and audits why', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-disconnect')
    const fake = fakeKelpie()
    await connect(team, fake)

    const view = valueOf(await serviceWith(fake).disconnect(team.owner, team.workspace.slug))

    expect(view).toMatchObject({ status: 'disconnected', webhookStatus: 'none', webhookFailure: null })
    expect(fake.webhooks).toEqual([])
    const row = await storedRow(team.workspace.id)
    expect(row?.kelpieWebhookId).toBeNull()
    expect(row?.sealedWebhookSecret).toBeNull()

    const entries = await webhookAudit(team.workspace.id)
    expect(entries.map((entry) => entry.action)).toEqual(['kelpie_connection.webhook_registered', 'kelpie_connection.webhook_removed'])
    expect(entries[1]?.details).toEqual({ kelpieWebhookId: 'whk_fake_1', reason: 'disconnected' })
  })

  it('still disconnects when Kelpie cannot delete the webhook', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-disconnect-fail')
    await connect(team, fakeKelpie())

    const view = valueOf(await serviceWith(fakeKelpie({ deleteWebhookStatus: 503 })).disconnect(team.owner, team.workspace.slug))

    expect(view).toMatchObject({ status: 'disconnected', webhookStatus: 'none' })
  })

  it('retires the old webhook with the old key when the key changes, then registers a new one', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-hook-new-key')
    const fake = fakeKelpie()
    await connect(team, fake)

    const view = await connect(team, fake, OTHER_KEY)

    expect(view).toMatchObject({ status: 'working', webhookStatus: 'registered' })
    expect(fake.webhooks.map((webhook) => webhook.id)).toEqual(['whk_fake_2'])
    const deletes = fake.calls.filter((call) => call.method === 'DELETE')
    expect(deletes.map((call) => call.authorization)).toEqual([`Bearer ${KEY}`])

    const entries = await webhookAudit(team.workspace.id)
    expect(entries.map((entry) => entry.action)).toEqual([
      'kelpie_connection.webhook_registered',
      'kelpie_connection.webhook_removed',
      'kelpie_connection.webhook_registered',
    ])
    expect(entries[1]?.details).toEqual({ kelpieWebhookId: 'whk_fake_1', reason: 'connection_changed' })
    expect((await storedRow(team.workspace.id))?.kelpieWebhookId).toBe('whk_fake_2')
  })
})
