import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { createKelpieClient, KELPIE_FAILURE_MESSAGES } from '../kelpie/kelpieClient.ts'
import { createSearchBudget } from '../kelpie/searchBudget.ts'
import type { SearchBudget } from '../kelpie/searchBudget.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, generousSearchBudget, testKelpieService, TEST_SECRET_ENCRYPTION_KEY } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import { createKelpieContactsCache, createKelpieProvider, KELPIE_CONTACTS_CACHE_TTL_MS, KELPIE_PROVIDER_DECLARATION, parseKelpieAddress } from './kelpieProvider.ts'
import { createExternalRefProviderRegistry, InvalidExternalRefProviderError, truncateText } from './provider.ts'
import type { ExternalRefProvider } from './provider.ts'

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

/** A Lumen workspace connected to a fake Kelpie that reaches ADDRESS with KEY. Returns its id. */
async function connectedWorkspace(label: string): Promise<string> {
  const team = await createRecordTeam(database.db, label)
  const connected = await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(team.owner, team.workspace.slug, {
    baseUrl: ADDRESS,
    apiKey: KEY,
  })

  expect(connected.kind).toBe('ok')
  return team.workspace.id
}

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
    const provider = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
      client: createKelpieClient({ fetch, timeoutMs: 1 }),
      logger: silentLogger,
      searchBudget: generousSearchBudget(),
      contactsCache: createKelpieContactsCache(() => Date.now()),
    })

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
    const provider = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(key),
      client: createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }),
      logger: silentLogger,
      searchBudget: generousSearchBudget(),
      contactsCache: createKelpieContactsCache(() => Date.now()),
    })

    return { fake, provider }
  }

  it('reads from the connection with its key, and builds the link from the connection origin', async () => {
    const workspaceId = await connectedWorkspace('kprov-found')
    const long = 'n'.repeat(250)
    const { fake, provider } = providerWith({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: long, summary: 'Hosting' } } })

    const result = await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })

    expect(result).toEqual({
      kind: 'found',
      snapshot: { displayName: 'n'.repeat(200), summary: 'Hosting', status: null, url: `${ADDRESS}/companies/${COMPANY}`, source: FAKE_KELPIE_WORKSPACE.id },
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

  describe('the stage of a deal, opportunity or partnership (VEL-560)', () => {
    const DEAL = 'del_01J8ZQ3R9V6X'
    const STAGE = 'stg_01J8ZQ3R9V6X'

    it('reads the stage the record names once, and keeps its label as the status', async () => {
      const workspaceId = await connectedWorkspace('kprov-stage')
      const { fake, provider } = providerWith({
        records: { [`deals/${DEAL}`]: { id: DEAL, name: 'Renewal', stage_id: STAGE } },
        stages: { [STAGE]: { id: STAGE, kind: 'deal', slug: 'proposal', label: 'Proposal sent', open: true } },
      })

      expect(await provider.fetch({ workspaceId, objectType: 'deal', externalId: DEAL, expectedSource: null })).toEqual({
        kind: 'found',
        snapshot: { displayName: 'Renewal', summary: null, status: 'Proposal sent', url: `${ADDRESS}/deals/${DEAL}`, source: FAKE_KELPIE_WORKSPACE.id },
      })
      expect(fake.calls).toEqual([
        { method: 'GET', url: `${ADDRESS}/v1/deals/${DEAL}`, authorization: `Bearer ${KEY}` },
        { method: 'GET', url: `${ADDRESS}/v1/pipeline_stages/${STAGE}`, authorization: `Bearer ${KEY}` },
      ])
    })

    it('cleans the label like a name, cuts it to 100 characters, and keeps none when nothing visible is left', async () => {
      const workspaceId = await connectedWorkspace('kprov-stage-clean')
      const read = async (label: string) => {
        const { provider } = providerWith({ records: { [`opportunities/opp_1`]: { id: 'opp_1', name: 'Grant', stage_id: STAGE } }, stages: { [STAGE]: { id: STAGE, label } } })
        const result = await provider.fetch({ workspaceId, objectType: 'opportunity', externalId: 'opp_1', expectedSource: null })

        return result.kind === 'found' ? result.snapshot.status : result.kind
      }

      expect(await read('Neg\u0000oti\u202Eating\n now ')).toBe('Negotiating now')
      expect(await read('s'.repeat(150))).toBe('s'.repeat(100))
      expect(await read('\u200B\u0000 ')).toBeNull()
    })

    it('keeps no status, and reads no stage, for a record that names none or a company', async () => {
      const workspaceId = await connectedWorkspace('kprov-stage-none')
      const { fake, provider } = providerWith({
        records: { 'partnerships/par_1': { id: 'par_1', name: 'Reseller', stage_id: null }, [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme', stage_id: STAGE } },
        stages: { [STAGE]: { id: STAGE, label: 'Won' } },
      })

      expect(await provider.fetch({ workspaceId, objectType: 'partnership', externalId: 'par_1', expectedSource: null })).toMatchObject({ kind: 'found', snapshot: { status: null } })
      // Kelpie's companies have no stage, so a stage_id sent on one is not read.
      expect(await provider.fetch({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: null })).toMatchObject({ kind: 'found', snapshot: { status: null } })
      expect(fake.calls.map((call) => new URL(call.url).pathname)).toEqual(['/v1/partnerships/par_1', `/v1/companies/${COMPANY}`])
    })

    it('refuses a name with nothing visible before reading the stage, so a failing stage read is not reported instead', async () => {
      const workspaceId = await connectedWorkspace('kprov-stage-blank-name')
      const { fake, provider } = providerWith({ stageStatus: 503, records: { [`deals/${DEAL}`]: { id: DEAL, name: '\u200B\u0000', stage_id: STAGE } } })

      expect(await provider.fetch({ workspaceId, objectType: 'deal', externalId: DEAL, expectedSource: null })).toMatchObject({ kind: 'unavailable', reason: 'unexpected_answer' })
      expect(fake.calls.map((call) => new URL(call.url).pathname)).toEqual([`/v1/deals/${DEAL}`])
    })

    it.each<[FakeKelpieOptions, string]>([
      [{ stageStatus: 403 }, 'missing_scope'],
      [{ stageStatus: 404 }, 'unexpected_answer'],
      [{ stageStatus: 503 }, 'kelpie_error'],
    ])('answers unavailable for the whole fetch when the stage read fails: %j', async (options, reason) => {
      const workspaceId = await connectedWorkspace('kprov-stage-fail')
      const { provider } = providerWith({ ...options, records: { [`deals/${DEAL}`]: { id: DEAL, name: 'Renewal', stage_id: STAGE } } })

      const result = await provider.fetch({ workspaceId, objectType: 'deal', externalId: DEAL, expectedSource: null })

      expect(result).toEqual({ kind: 'unavailable', reason, message: KELPIE_FAILURE_MESSAGES[reason as keyof typeof KELPIE_FAILURE_MESSAGES] })
      expect(JSON.stringify(result)).not.toContain(KEY)
    })
  })
})

describe('searching Kelpie (VEL-558)', () => {
  const ACME = { id: COMPANY, title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' }

  function searchingProvider(options: FakeKelpieOptions, budget: SearchBudget = generousSearchBudget(), key = TEST_SECRET_ENCRYPTION_KEY) {
    const fake = fakeKelpie(options)
    const provider = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(key),
      client: createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }),
      logger: silentLogger,
      searchBudget: budget,
      contactsCache: createKelpieContactsCache(() => Date.now()),
    })

    return { fake, provider }
  }

  function search(provider: ExternalRefProvider, workspaceId: string, objectType = 'company', callerKey = 'caller-1') {
    if (provider.search === undefined) {
      throw new Error('The Kelpie provider has no search')
    }

    return provider.search({ workspaceId, objectType, query: 'acme', limit: 10, callerKey })
  }

  it('declares that it searches, and the registry refuses a provider whose search does not match', () => {
    const { provider } = searchingProvider({})
    const { search: _search, ...withoutSearch } = provider

    expect(KELPIE_PROVIDER_DECLARATION.searchable).toBe(true)
    expect(() => createExternalRefProviderRegistry([withoutSearch])).toThrow(InvalidExternalRefProviderError)
    expect(() => createExternalRefProviderRegistry([{ ...provider, searchable: false }])).toThrow(InvalidExternalRefProviderError)

    // A picked result is added by its id, so a provider that searches must read ids.
    const { parseAddress: _parseAddress, ...withoutParser } = provider
    expect(() => createExternalRefProviderRegistry([withoutParser])).toThrow(/parseAddress/u)
  })

  it('searches the collection with the connection’s key, and links to the collection list for creating an item', async () => {
    const workspaceId = await connectedWorkspace('ksearch-found')
    const { fake, provider } = searchingProvider({ searchItems: { company: [ACME] } })

    expect(await search(provider, workspaceId)).toEqual({
      kind: 'found',
      items: [{ externalId: COMPANY, displayName: 'Acme Hosting', description: 'acme.example', detail: 'Our hosting provider' }],
      createUrl: `${ADDRESS}/companies`,
    })
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.url).toBe(`${ADDRESS}/v1/search?q=acme&type=company&limit=10`)
    expect(fake.calls[0]?.authorization).toBe(`Bearer ${KEY}`)
  })

  it('cleans the text Kelpie sends, cuts it to the stored limits, and drops results it could never add', async () => {
    const workspaceId = await connectedWorkspace('ksearch-clean')
    const items = [
      { id: COMPANY, title: 'Ac\u0000me\u202E  Pty\nLtd', subtitle: '\u200B', snippet: 'First\r\nSecond\u0000' },
      { id: 'com_long', title: 'n'.repeat(250), subtitle: null, snippet: 's'.repeat(600) },
      { id: '../admin', title: 'Unsafe id' },
      { id: '', title: 'Empty id' },
      { id: 'com_untitled' },
      { id: 'com_blank', title: '\u200B\u0000' },
    ]
    const { provider } = searchingProvider({ searchItems: { company: items } })

    expect(await search(provider, workspaceId)).toEqual({
      kind: 'found',
      items: [
        { externalId: COMPANY, displayName: 'Acme Pty Ltd', description: null, detail: 'First\nSecond' },
        { externalId: 'com_long', displayName: 'n'.repeat(200), description: null, detail: 's'.repeat(500) },
      ],
      createUrl: `${ADDRESS}/companies`,
    })
  })

  it('answers not_connected, or not_checked, without calling Kelpie or using the budget', async () => {
    const team = await createRecordTeam(database.db, 'ksearch-none')
    const unchecked = await connectedWorkspace('ksearch-unchecked')
    await database.db.update(kelpieConnection).set({ kelpieWorkspaceId: null, kelpieWorkspaceName: null }).where(eq(kelpieConnection.workspaceId, unchecked))
    const budget = createSearchBudget({ perWindow: 1, perCallerPerWindow: 1, now: () => 0 })
    const { fake, provider } = searchingProvider({ searchItems: { company: [ACME] } }, budget)

    expect(await search(provider, team.workspace.id)).toEqual({ kind: 'not_connected' })
    expect(await search(provider, unchecked)).toMatchObject({ kind: 'unavailable', reason: 'not_checked' })
    expect(fake.calls).toHaveLength(0)
    expect(budget.take(team.workspace.id, 'caller-1')).toBe(true)
    expect(budget.take(unchecked, 'caller-1')).toBe(true)
  })

  it('answers rate_limited without calling Kelpie once the workspace has used its budget, and maps Kelpie’s own 429 the same way', async () => {
    const workspaceId = await connectedWorkspace('ksearch-budget')
    const other = await connectedWorkspace('ksearch-budget-other')
    const { fake, provider } = searchingProvider({ searchItems: { company: [ACME] } }, createSearchBudget({ perWindow: 3, perCallerPerWindow: 2, now: () => 0 }))

    expect((await search(provider, workspaceId)).kind).toBe('found')
    expect((await search(provider, workspaceId)).kind).toBe('found')
    // Over the caller's share: refused, while another caller in the workspace still searches.
    const refused = await search(provider, workspaceId)
    expect(refused).toMatchObject({ kind: 'unavailable', reason: 'rate_limited' })
    expect((await search(provider, workspaceId, 'company', 'caller-2')).kind).toBe('found')
    // Over the workspace's budget: refused for every caller.
    expect(await search(provider, workspaceId, 'company', 'caller-3')).toEqual(refused)
    expect(refused).toMatchObject({ kind: 'unavailable', reason: 'rate_limited', message: expect.stringMatching(/searches/u) })
    expect(fake.calls).toHaveLength(3)
    expect((await search(provider, other)).kind).toBe('found')

    const limited = searchingProvider({ searchStatus: 429 }).provider
    expect(await search(limited, workspaceId)).toEqual(refused)
  })

  it('maps Kelpie failures to unavailable with a message, and never shows the key', async () => {
    const workspaceId = await connectedWorkspace('ksearch-failing')
    const { provider } = searchingProvider({ searchStatus: 401 })

    const result = await search(provider, workspaceId)

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'key_refused' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('answers unavailable when the saved key will not open', async () => {
    const workspaceId = await connectedWorkspace('ksearch-unreadable')
    const { fake, provider } = searchingProvider({}, generousSearchBudget(), Buffer.alloc(32, 0x24))

    expect(await search(provider, workspaceId)).toMatchObject({ kind: 'unavailable', reason: 'key_unreadable' })
    expect(fake.calls).toHaveLength(0)
  })

  it('searches each object type in its own collection', async () => {
    const workspaceId = await connectedWorkspace('ksearch-deal')
    const { fake, provider } = searchingProvider({ searchItems: { deal: [{ id: 'del_1', title: 'Renewal' }] } })

    expect(await search(provider, workspaceId, 'deal')).toEqual({
      kind: 'found',
      items: [{ externalId: 'del_1', displayName: 'Renewal', description: null, detail: null }],
      createUrl: `${ADDRESS}/deals`,
    })
    expect(new URL(fake.calls[0]?.url ?? '').searchParams.get('type')).toBe('deal')
  })
})

describe('listing the contacts at a Kelpie company (VEL-559)', () => {
  const PERSON = 'per_01J8ZQ3R9V6Y'
  const DEAL = 'del_01J8ZQ3R9V6Z'

  /** A provider whose contacts cache runs on `clock`, so a test moves time on without waiting. */
  function contactsProvider(options: FakeKelpieOptions, clock: { now: number }, cache = createKelpieContactsCache(() => clock.now)) {
    const fake = fakeKelpie(options)
    const provider = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
      client: createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }),
      logger: silentLogger,
      searchBudget: generousSearchBudget(),
      contactsCache: cache,
    })

    return { fake, provider, cache }
  }

  function contactsReader(provider: ExternalRefProvider): NonNullable<ExternalRefProvider['contacts']> {
    if (provider.contacts === undefined) {
      throw new Error('the Kelpie provider has no contacts reader')
    }

    return provider.contacts
  }

  function readCompany(provider: ExternalRefProvider, workspaceId: string, externalId = COMPANY) {
    return contactsReader(provider)({ workspaceId, objectType: 'company', externalId, expectedSource: null })
  }

  it('cleans each person, drops one with no usable id or name, and builds the person link from the connection origin', async () => {
    const workspaceId = await connectedWorkspace('kcon-clean')
    const { provider } = contactsProvider(
      {
        people: [
          { id: PERSON, name: '  Dana\u200B   Smith ', email: ' dana@acme.example ' },
          { id: 'per_blank', name: '   ' },
          { id: 'per_plain', name: 'Sam Lee', email: null },
          { id: 'bad id/../x', name: 'Nobody' },
        ],
        positions: [
          { person_id: PERSON, title: 'CTO' },
          { person_id: PERSON, title: 'CTO' },
          { person_id: PERSON, title: '  Board\u0007 observer ' },
        ],
      },
      { now: 1_000_000 },
    )

    expect(await readCompany(provider, workspaceId)).toEqual({
      kind: 'found',
      contacts: [
        { externalId: PERSON, name: 'Dana Smith', email: 'dana@acme.example', titles: ['CTO', 'Board observer'], url: `${ADDRESS}/people/${PERSON}` },
        { externalId: 'per_plain', name: 'Sam Lee', email: null, titles: [], url: `${ADDRESS}/people/per_plain` },
      ],
      truncated: false,
    })
  })

  it('answers not_found for an id Kelpie could not hold, without calling Kelpie', async () => {
    const workspaceId = await connectedWorkspace('kcon-badid')
    const { fake, provider } = contactsProvider({}, { now: 1 })

    expect(await readCompany(provider, workspaceId, '../admin')).toEqual({ kind: 'not_found' })
    expect(fake.calls).toHaveLength(0)
  })

  it('answers not_connected for a workspace with no connection, without calling Kelpie', async () => {
    const team = await createRecordTeam(database.db, 'kcon-none')
    const { fake, provider } = contactsProvider({}, { now: 1 })

    expect(await readCompany(provider, team.workspace.id)).toEqual({ kind: 'not_connected' })
    expect(fake.calls).toHaveLength(0)
  })

  it('answers unavailable, without calling Kelpie, when the connection now reaches another Kelpie workspace', async () => {
    const workspaceId = await connectedWorkspace('kcon-moved')
    const { fake, provider } = contactsProvider({}, { now: 1 })

    const result = await contactsReader(provider)({ workspaceId, objectType: 'company', externalId: COMPANY, expectedSource: `kelpie-ws-${randomUUID()}` })

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'source_changed' })
    expect(fake.calls).toHaveLength(0)
  })

  it('maps Kelpie failures to unavailable with a message, and never shows the key', async () => {
    const workspaceId = await connectedWorkspace('kcon-failing')
    const { provider } = contactsProvider({ contactsStatus: 401 }, { now: 1 })

    const result = await readCompany(provider, workspaceId)

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'key_refused', message: KELPIE_FAILURE_MESSAGES.key_refused })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('holds a successful read for one minute, then asks Kelpie again', async () => {
    const workspaceId = await connectedWorkspace('kcon-cache')
    const clock = { now: 1_000_000 }
    const { fake, provider } = contactsProvider({ people: [{ id: PERSON, name: 'Dana Smith' }] }, clock)

    expect(await readCompany(provider, workspaceId)).toMatchObject({ kind: 'found' })
    expect(fake.calls).toHaveLength(2)

    clock.now += KELPIE_CONTACTS_CACHE_TTL_MS - 1
    expect(await readCompany(provider, workspaceId)).toMatchObject({ kind: 'found' })
    expect(fake.calls).toHaveLength(2)

    clock.now += 1
    expect(await readCompany(provider, workspaceId)).toMatchObject({ kind: 'found' })
    expect(fake.calls).toHaveLength(4)
  })

  it('does not hold a failed read, so the next read asks Kelpie again', async () => {
    const workspaceId = await connectedWorkspace('kcon-failed-not-held')
    const clock = { now: 1_000_000 }
    const cache = createKelpieContactsCache(() => clock.now)

    const down = contactsProvider({ contactsStatus: 503 }, clock, cache)
    expect(await readCompany(down.provider, workspaceId)).toMatchObject({ kind: 'unavailable', reason: 'kelpie_error' })

    const back = contactsProvider({ people: [{ id: PERSON, name: 'Dana Smith' }] }, clock, cache)
    expect(await readCompany(back.provider, workspaceId)).toMatchObject({ kind: 'found' })
    expect(back.fake.calls).toHaveLength(2)
  })

  it('answers not_connected as soon as the connection is removed, even within a minute of a read', async () => {
    const team = await createRecordTeam(database.db, 'kcon-disconnect')
    const kelpie = testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 }))
    expect((await kelpie.connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY })).kind).toBe('ok')
    const { provider } = contactsProvider({ people: [{ id: PERSON, name: 'Dana Smith' }] }, { now: 1_000_000 })

    expect(await readCompany(provider, team.workspace.id)).toMatchObject({ kind: 'found' })

    expect((await kelpie.disconnect(team.owner, team.workspace.slug)).kind).toBe('ok')
    expect(await readCompany(provider, team.workspace.id)).toEqual({ kind: 'not_connected' })
  })

  it('refuses a read for an object type with no contacts, because only a bug could ask', async () => {
    const workspaceId = await connectedWorkspace('kcon-deal')
    const { fake, provider } = contactsProvider({}, { now: 1 })

    await expect(contactsReader(provider)({ workspaceId, objectType: 'deal', externalId: DEAL, expectedSource: null })).rejects.toThrow(/no contacts/u)
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses a provider that declares contacts but has none, and one that has contacts but declares none', () => {
    const { provider } = contactsProvider({}, { now: 1 })
    const { contacts: _contacts, ...withoutContacts } = provider
    const declaresNone: ExternalRefProvider = { ...provider, objectTypes: provider.objectTypes.map(({ contacts: _declared, ...type }) => type) }

    expect(() => createExternalRefProviderRegistry([withoutContacts])).toThrow(/declares contacts, but has no contacts/u)
    expect(() => createExternalRefProviderRegistry([declaresNone])).toThrow(/has contacts, but declares none/u)
    expect(() => createExternalRefProviderRegistry([provider])).not.toThrow(InvalidExternalRefProviderError)
  })
})
