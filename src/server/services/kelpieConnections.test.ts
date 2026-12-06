import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordTeam, recordCaller } from '../testing/records.ts'
import type { AccountRecordCaller, RecordTeam } from '../testing/records.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, testKelpieService, TEST_SECRET_ENCRYPTION_KEY } from '../testing/kelpie.ts'
import type { FakeKelpie } from '../testing/kelpie.ts'
import { createKelpieClient, KELPIE_FAILURE_MESSAGES } from '../kelpie/kelpieClient.ts'
import type { KelpieClient } from '../kelpie/kelpieClient.ts'
import type { KelpieConnectionView, KelpieOutcome, KelpieRefusal } from './kelpieConnections.ts'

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

function serviceWith(fake: FakeKelpie = fakeKelpie()) {
  return testKelpieService(database.db, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))
}

function valueOf(outcome: KelpieOutcome<KelpieConnectionView>): KelpieConnectionView {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

function refusalOf(outcome: KelpieOutcome<KelpieConnectionView>): KelpieRefusal {
  if (outcome.kind !== 'refused') {
    throw new Error(`Expected a refusal, got ${JSON.stringify(outcome)}`)
  }

  return outcome.refusal
}

async function storedRow(workspaceId: string) {
  const [row] = await database.db.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, workspaceId))

  return row
}

/** Audit entries about a workspace's Kelpie connection, oldest first. */
async function kelpieAudit(workspaceId: string) {
  const entries = await auditEntriesAbout(database.db, workspaceId)

  return entries.filter((entry) => entry.action.startsWith('kelpie_connection.'))
}

async function connectWorking(team: RecordTeam, apiKey = KEY, baseUrl = ADDRESS): Promise<KelpieConnectionView> {
  return valueOf(await serviceWith().connect(team.owner, team.workspace.slug, { baseUrl, apiKey }))
}

describe('connecting a workspace to Kelpie Cloud', () => {
  it('saves the key, checks it, and shows the connection working, with the Kelpie workspace it reaches', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-connect')
    const fake = fakeKelpie()
    const view = valueOf(await serviceWith(fake).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))

    expect(view).toEqual({
      status: 'working',
      baseUrl: ADDRESS,
      keyLastFour: '1234',
      kelpieWorkspace: FAKE_KELPIE_WORKSPACE,
      lastError: null,
      lastCheckedAt: expect.any(Date),
      webhookStatus: 'registered',
      webhookFailure: null,
    })
    // The four checked reads, then the webhook list and the registration.
    expect(fake.calls).toHaveLength(6)
  })

  it('never returns the key, and stores it sealed rather than in clear', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-sealed')
    const view = await connectWorking(team)
    const row = await storedRow(team.workspace.id)

    expect(JSON.stringify(view)).not.toContain(KEY)
    expect(row?.sealedKey).toBeTruthy()
    expect(row?.sealedKey).not.toContain(KEY)
    expect(createSecretCipher(TEST_SECRET_ENCRYPTION_KEY).open(row?.sealedKey ?? '', team.workspace.id)).toBe(KEY)
  })

  it('audits the connection once, with no details', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-audit-connect')
    await connectWorking(team)

    const entries = await kelpieAudit(team.workspace.id)

    expect(entries.map((entry) => entry.action)).toEqual(['kelpie_connection.connected', 'kelpie_connection.webhook_registered'])
    expect(entries[0]).toMatchObject({ targetType: 'kelpie_connection', workspaceId: team.workspace.id, surface: 'api', actorKind: 'account', details: {} })
  })

  it('keeps a key Kelpie refuses, and shows why it fails', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-refused')
    const view = valueOf(await serviceWith(fakeKelpie({ mcpStatus: 401 })).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))

    expect(view).toMatchObject({
      status: 'failing',
      baseUrl: ADDRESS,
      keyLastFour: '1234',
      kelpieWorkspace: null,
      lastError: KELPIE_FAILURE_MESSAGES.key_refused,
    })
    expect((await storedRow(team.workspace.id))?.sealedKey).toBeTruthy()
  })
})

describe('changing a workspace’s Kelpie connection', () => {
  it('audits a new key as a replaced key, and reads the Kelpie workspace again', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-new-key')
    await connectWorking(team)
    const view = await connectWorking(team, OTHER_KEY)

    expect(view).toMatchObject({ status: 'working', keyLastFour: '5678', kelpieWorkspace: FAKE_KELPIE_WORKSPACE })

    const entries = (await kelpieAudit(team.workspace.id)).filter((entry) => !entry.action.startsWith('kelpie_connection.webhook_'))
    expect(entries.map((entry) => entry.action)).toEqual(['kelpie_connection.connected', 'kelpie_connection.changed'])
    expect(entries[1]?.details).toEqual({ baseUrlChanged: false, keyReplaced: true })
  })

  it('audits a changed address alone as a change of address, and keeps the saved key', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-new-address')
    await connectWorking(team)
    const view = await connectWorking(team, KEY, 'http://localhost:3000')

    expect(view).toMatchObject({ status: 'working', baseUrl: 'http://localhost:3000', keyLastFour: '1234' })

    const entries = (await kelpieAudit(team.workspace.id)).filter((entry) => !entry.action.startsWith('kelpie_connection.webhook_'))
    expect(entries[1]?.details).toEqual({ baseUrlChanged: true, keyReplaced: false })
  })

  it('refuses an address that is not Kelpie Cloud, or a key of the wrong shape, before any check runs', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-bad-input')
    const fake = fakeKelpie()
    const service = testKelpieService(database.db, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))

    expect(refusalOf(await service.connect(team.owner, team.workspace.slug, { baseUrl: 'http://au.kelpiecrm.com', apiKey: KEY }))).toBe('invalid_address')
    expect(refusalOf(await service.connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: 'sk_live_not_a_kelpie_key' }))).toBe('invalid_key')
    expect(fake.calls).toHaveLength(0)
    expect(await storedRow(team.workspace.id)).toBeUndefined()
  })

  it('removes the saved key on disconnect, keeps the address, and audits it once', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-disconnect')
    await connectWorking(team)
    const view = valueOf(await serviceWith().disconnect(team.owner, team.workspace.slug))

    expect(view).toEqual({
      status: 'disconnected',
      baseUrl: ADDRESS,
      keyLastFour: null,
      kelpieWorkspace: null,
      lastError: null,
      lastCheckedAt: null,
      webhookStatus: 'none',
      webhookFailure: null,
    })
    expect((await storedRow(team.workspace.id))?.sealedKey).toBeNull()

    valueOf(await serviceWith().disconnect(team.owner, team.workspace.slug))

    const entries = (await kelpieAudit(team.workspace.id)).filter((entry) => !entry.action.startsWith('kelpie_connection.webhook_'))
    expect(entries.map((entry) => entry.action)).toEqual(['kelpie_connection.connected', 'kelpie_connection.removed'])
  })
})

describe('testing a saved key', () => {
  it('checks the saved key again and records the new result, without an audit entry', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-test')
    await connectWorking(team)
    // A check writes no entry of its own. Each fake Kelpie starts with no webhooks, so the webhook entries are left out here.
    const checkAudit = async () => (await kelpieAudit(team.workspace.id)).filter((entry) => !entry.action.startsWith('kelpie_connection.webhook_'))
    const before = (await checkAudit()).length

    const failing = valueOf(await serviceWith(fakeKelpie({ companiesStatus: 403 })).test(team.owner, team.workspace.slug))
    expect(failing).toMatchObject({ status: 'failing', lastError: KELPIE_FAILURE_MESSAGES.missing_scope })

    const working = valueOf(await serviceWith().test(team.owner, team.workspace.slug))
    expect(working).toMatchObject({ status: 'working', lastError: null })

    expect((await checkAudit()).length).toBe(before)
  })

  it('refuses when no key is saved', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-test-empty')

    expect(refusalOf(await serviceWith().test(team.owner, team.workspace.slug))).toBe('not_connected')
  })

  it('reports a saved key that will not open as unreadable, without failing', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-unreadable')
    await connectWorking(team)
    const sealedUnderAnotherKey = createSecretCipher(Buffer.alloc(32, 0x09)).seal(KEY, team.workspace.id)
    await database.db.update(kelpieConnection).set({ sealedKey: sealedUnderAnotherKey }).where(eq(kelpieConnection.workspaceId, team.workspace.id))

    const view = valueOf(await serviceWith().test(team.owner, team.workspace.slug))

    expect(view).toMatchObject({ status: 'failing', lastError: KELPIE_FAILURE_MESSAGES.key_unreadable })
  })

  it('does not let a check overwrite a newer key’s status when the key changed while the check ran', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-cas')
    await valueOf(await serviceWith(fakeKelpie({ mcpStatus: 401 })).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))

    // A save lands while this check is in flight, so the stored key changes under it.
    const replacingKeyMidCheck: KelpieClient = {
      check: async () => {
        await database.db
          .update(kelpieConnection)
          .set({ sealedKey: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY).seal(KEY, team.workspace.id) })
          .where(eq(kelpieConnection.workspaceId, team.workspace.id))

        return { kind: 'working', workspace: FAKE_KELPIE_WORKSPACE }
      },
      getRecord: () => Promise.reject(new Error('This test reads no Kelpie record')),
      getStage: () => Promise.reject(new Error('This test reads no Kelpie stage')),
      search: () => Promise.reject(new Error('This test searches no Kelpie collection')),
      contacts: () => Promise.reject(new Error('This test lists no Kelpie contacts')),
      members: () => Promise.reject(new Error('This test lists no Kelpie members')),
      listWebhooks: () => Promise.reject(new Error('This test lists no Kelpie webhooks')),
      createWebhook: () => Promise.reject(new Error('This test registers no Kelpie webhook')),
      getWebhook: () => Promise.reject(new Error('This test reads no Kelpie webhook')),
      deleteWebhook: () => Promise.reject(new Error('This test deletes no Kelpie webhook')),
    }
    const view = valueOf(await testKelpieService(database.db, replacingKeyMidCheck).test(team.owner, team.workspace.slug))

    expect(view).toMatchObject({ status: 'failing', lastError: KELPIE_FAILURE_MESSAGES.key_refused })
  })
})

describe('who may use a workspace’s Kelpie connection', () => {
  it('lets only an owner connect, test, disconnect or read it', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-roles')
    const service = serviceWith()

    for (const member of [team.editor, team.viewer]) {
      expect(refusalOf(await service.read(member, team.workspace.slug))).toBe('forbidden')
      expect(refusalOf(await service.connect(member, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))).toBe('forbidden')
      expect(refusalOf(await service.test(member, team.workspace.slug))).toBe('forbidden')
      expect(refusalOf(await service.disconnect(member, team.workspace.slug))).toBe('forbidden')
    }

    expect(await storedRow(team.workspace.id)).toBeUndefined()
    expect(await kelpieAudit(team.workspace.id)).toEqual([])
  })

  it('answers not_found to an account the workspace does not reach', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-outsider')
    const outsider: AccountRecordCaller = await recordCaller(database.db, 'kelpie-stranger')
    const service = serviceWith()

    expect(refusalOf(await service.read(outsider, team.workspace.slug))).toBe('not_found')
    expect(refusalOf(await service.connect(outsider, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))).toBe('not_found')
    expect(refusalOf(await service.disconnect(outsider, team.workspace.slug))).toBe('not_found')
  })

  it('keeps one workspace’s connection out of another workspace’s view', async () => {
    const connected = await createRecordTeam(database.db, 'kelpie-isolated-a')
    const other = await createRecordTeam(database.db, 'kelpie-isolated-b')
    await connectWorking(connected)

    const view = valueOf(await serviceWith().read(other.owner, other.workspace.slug))

    expect(view).toMatchObject({ status: 'disconnected', keyLastFour: null, baseUrl: null })
  })
})

describe('rolling back a connection', () => {
  it('leaves no connection behind when its audit entry cannot be written', async () => {
    const team = await createRecordTeam(database.db, 'kelpie-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: team.workspace.id, action: 'kelpie_connection.connected' })

    try {
      await expect(serviceWith().connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await storedRow(team.workspace.id)).toBeUndefined()
    expect(valueOf(await serviceWith().read(team.owner, team.workspace.slug))).toMatchObject({ status: 'disconnected' })
  })
})
