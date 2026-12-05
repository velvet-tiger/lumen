import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, testKelpieService, TEST_SECRET_ENCRYPTION_KEY } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import { createKelpieProvider, parseKelpieAddress } from './kelpieProvider.ts'
import { createExternalRefProviderRegistry, InvalidExternalRefProviderError, truncateText } from './provider.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const ADDRESS = 'https://au.kelpiecrm.com'
const KEY = 'kp_live_provider_key_4321'
const COMPANY = 'com_01J8ZQ3R9V6X'

describe('reading a pasted Kelpie id or address', () => {
  it.each([
    [COMPANY, { objectType: null, externalId: COMPANY }],
    [`  ${COMPANY}  `, { objectType: null, externalId: COMPANY }],
    [`${ADDRESS}/companies/${COMPANY}`, { objectType: 'company', externalId: COMPANY }],
    [`${ADDRESS}/deals/del_1/`, { objectType: 'deal', externalId: 'del_1' }],
    [`${ADDRESS}/opportunities/opp_1?tab=notes#top`, { objectType: 'opportunity', externalId: 'opp_1' }],
    ['http://localhost:5173/partnerships/par_1', { objectType: 'partnership', externalId: 'par_1' }],
  ])('reads %j', (input, expected) => {
    expect(parseKelpieAddress(input)).toEqual(expected)
  })

  it.each([
    [''],
    ['com 01'],
    ['com_01/../x'],
    [`javascript:alert(1)`],
    [`ftp://au.kelpiecrm.com/companies/${COMPANY}`],
    [`${ADDRESS}/people/per_1`],
    [`${ADDRESS}/companies/${COMPANY}/notes`],
    [`${ADDRESS}/companies/%E0%A4%A`],
    [`${ADDRESS}/companies/com%2F01`],
    ['x'.repeat(201)],
  ])('refuses %j', (input) => {
    expect(parseKelpieAddress(input)).toBeNull()
  })
})

describe('the provider registry', () => {
  it('refuses two providers with one name', () => {
    const provider = createKelpieProvider({ db: database.db, cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY), client: createKelpieClient({ fetch, timeoutMs: 1 }), logger: silentLogger })

    expect(createExternalRefProviderRegistry([provider]).find('kelpie')).toBe(provider)
    expect(createExternalRefProviderRegistry([provider]).find('other')).toBeNull()
    expect(() => createExternalRefProviderRegistry([provider, provider])).toThrow(InvalidExternalRefProviderError)
  })

  it('cuts text by character, never inside one', () => {
    expect(truncateText('abc', 5)).toBe('abc')
    expect(truncateText('a😀b', 2)).toBe('a😀')
  })
})

describe('fetching a Kelpie record', () => {
  function providerWith(options: FakeKelpieOptions, key = TEST_SECRET_ENCRYPTION_KEY) {
    const fake = fakeKelpie(options)
    const provider = createKelpieProvider({ db: database.db, cipher: createSecretCipher(key), client: createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }), logger: silentLogger })

    return { fake, provider }
  }

  async function connectedWorkspace(label: string): Promise<string> {
    const team = await createRecordTeam(database.db, label)
    const connected = await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(team.owner, team.workspace.slug, {
      baseUrl: ADDRESS,
      apiKey: KEY,
    })

    expect(connected.kind).toBe('ok')
    return team.workspace.id
  }

  it('reads from the connection with its key, and builds the link from the connection origin', async () => {
    const workspaceId = await connectedWorkspace('kprov-found')
    const long = 'n'.repeat(250)
    const { fake, provider } = providerWith({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: long, summary: 'Hosting' } } })

    const result = await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })

    expect(result).toEqual({
      kind: 'found',
      snapshot: { displayName: 'n'.repeat(200), summary: 'Hosting', url: `${ADDRESS}/companies/${COMPANY}`, source: FAKE_KELPIE_WORKSPACE.id },
    })
    expect(fake.calls).toEqual([{ method: 'GET', url: `${ADDRESS}/v1/companies/${COMPANY}`, authorization: `Bearer ${KEY}` }])
  })

  it('answers not_connected for a workspace with no connection, or none with a key', async () => {
    const team = await createRecordTeam(database.db, 'kprov-none')
    const { provider } = providerWith({})

    expect(await provider.fetch({ workspaceId: team.workspace.id, objectType: 'company', externalId: COMPANY, expectedSource: null })).toEqual({ kind: 'not_connected' })

    const disconnected = await createRecordTeam(database.db, 'kprov-disconnected')
    const kelpie = testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 }))
    expect((await kelpie.connect(disconnected.owner, disconnected.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY })).kind).toBe('ok')
    expect((await kelpie.disconnect(disconnected.owner, disconnected.workspace.slug)).kind).toBe('ok')
    const [row] = await database.db.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, disconnected.workspace.id))
    expect(row?.sealedKey).toBeNull()
    expect(await provider.fetch({ workspaceId: disconnected.workspace.id, objectType: 'company', externalId: COMPANY, expectedSource: null })).toEqual({ kind: 'not_connected' })
  })

  it('answers unavailable, without calling Kelpie, when the connection now reaches another Kelpie workspace', async () => {
    const workspaceId = await connectedWorkspace('kprov-moved')
    const { fake, provider } = providerWith({})

    const result = await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: `kelpie-ws-${randomUUID()}` })

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'source_changed' })
    expect(fake.calls).toHaveLength(0)
  })

  it('answers unavailable when the saved key will not open', async () => {
    const workspaceId = await connectedWorkspace('kprov-unreadable')
    const { fake, provider } = providerWith({}, Buffer.alloc(32, 0x24))

    expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })).toMatchObject({ kind: 'unavailable', reason: 'key_unreadable' })
    expect(fake.calls).toHaveLength(0)
  })

  it('answers not_found for an id Kelpie could not hold, without calling Kelpie', async () => {
    const workspaceId = await connectedWorkspace('kprov-badid')
    const { fake, provider } = providerWith({})

    expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: '../admin', expectedSource: null })).toEqual({ kind: 'not_found' })
    expect(fake.calls).toHaveLength(0)
  })

  it('maps Kelpie failures to unavailable with a message, and never shows the key', async () => {
    const workspaceId = await connectedWorkspace('kprov-failing')
    const { provider } = providerWith({ recordStatus: 401 })

    const result = await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'key_refused' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('answers unavailable, without calling Kelpie, while Lumen does not know which Kelpie workspace the connection reaches', async () => {
    const workspaceId = await connectedWorkspace('kprov-unchecked')
    await database.db.update(kelpieConnection).set({ kelpieWorkspaceId: null, kelpieWorkspaceName: null }).where(eq(kelpieConnection.workspaceId, workspaceId))
    const { fake, provider } = providerWith({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme' } } })

    for (const expectedSource of [null, FAKE_KELPIE_WORKSPACE.id]) {
      expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource })).toMatchObject({ kind: 'unavailable', reason: 'not_checked' })
    }

    expect(fake.calls).toHaveLength(0)
  })

  it('removes hidden and control characters from the name and summary Kelpie sends', async () => {
    const workspaceId = await connectedWorkspace('kprov-hidden')
    const name = 'Ac\u0000me\u202E\u200B  Pty\nLtd\u0007'
    const summary = 'First\r\nSecond\u0000\tline\u2066'
    const { provider } = providerWith({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name, summary } } })

    expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })).toMatchObject({
      kind: 'found',
      snapshot: { displayName: 'Acme Pty Ltd', summary: 'First\nSecond\tline' },
    })
  })

  it('answers unavailable when the name Kelpie sends has no visible characters', async () => {
    const workspaceId = await connectedWorkspace('kprov-blank')
    const { provider } = providerWith({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: '\u200B\u0000\u202E' } } })

    expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })).toMatchObject({ kind: 'unavailable', reason: 'unexpected_answer' })
  })
})
