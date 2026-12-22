import { randomUUID } from 'node:crypto'

import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import { externalRef, recordRevision } from '../db/schema/index.ts'
import { createKelpieContactsCache, createKelpieProvider, KELPIE_PROVIDER_DECLARATION } from '../externalRefs/kelpieProvider.ts'
import { createExternalRefProviderRegistry } from '../externalRefs/provider.ts'
import type { ExternalRefProvider } from '../externalRefs/provider.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { createSearchBudget } from '../externalRefs/searchBudget.ts'
import { createRecordTypeRegistry, EXTERNAL_REFS_PER_RECORD_MAX } from '../records/recordTypes.ts'
import { auditEntriesIn } from '../testing/audit.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, generousSearchBudget, testExternalRefService, testKelpieService, TEST_SECRET_ENCRYPTION_KEY } from '../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, TEST_NOTE_TYPE, testNote, testRecordService, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { createExternalRefService } from './externalRefs.ts'
import type { ExternalRefService } from './externalRefs.ts'
import type { RecordView } from './records.ts'

/**
 * External references (VEL-557, ADR-0026) against real Postgres, with a
 * fake Kelpie behind the real client. The test note type takes Kelpie
 * companies and deals.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const KEY = 'kp_live_reference_key_9876'
const ADDRESS = 'https://au.kelpiecrm.com'
const COMPANY = 'com_01J8ZQ3R9V6X'
const DEAL = 'del_01J8ZQ3R9V6Y'

const KELPIE_RECORDS = {
  [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting', summary: 'Our hosting provider' },
  [`deals/${DEAL}`]: { id: DEAL, name: 'Acme renewal 2027', summary: null },
}

function clientFor(options: FakeKelpieOptions) {
  return createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 })
}

function serviceWith(options: FakeKelpieOptions = { records: KELPIE_RECORDS }): ExternalRefService {
  return testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), clientFor(options))
}

/** A team whose workspace is connected to the fake Kelpie, with one note. */
async function connectedWorld(label: string): Promise<{ readonly team: RecordTeam; readonly note: RecordView }> {
  const team = await createRecordTeam(database.db, label)
  const connected = await testKelpieService(database.db, clientFor({})).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY })

  expect(connected.kind).toBe('ok')

  const note = okValue(await testRecordService(database.db).create(team.editor, team.workspace.slug, testNote(team, { title: `Note ${randomUUID()}` })))

  return { team, note }
}

async function revisionsOf(recordId: string) {
  return database.db.select().from(recordRevision).where(eq(recordRevision.recordId, recordId)).orderBy(asc(recordRevision.revision))
}

async function refAudit(workspaceId: string) {
  return (await auditEntriesIn(database.db, workspaceId)).filter((entry) => entry.action.startsWith('external_ref.'))
}

describe('adding an external reference', () => {
  it('fetches the snapshot, stores it, makes one revision holding the reference, and writes one audit entry', async () => {
    const { team, note } = await connectedWorld('xref-add')

    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', address: COMPANY, objectType: 'company' }))

    expect(added.revision).toBe(note.revision + 1)
    expect(added.ref).toMatchObject({
      provider: 'kelpie',
      providerDisplayName: 'Kelpie',
      objectType: 'company',
      label: 'Kelpie company',
      externalId: COMPANY,
      displayName: 'Acme Hosting',
      summary: 'Our hosting provider',
      status: null,
      url: `${ADDRESS}/companies/${COMPANY}`,
      goneAt: null,
    })

    const [stored] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))
    expect(stored?.source).toBe(FAKE_KELPIE_WORKSPACE.id)

    const revisions = await revisionsOf(note.id)
    expect(revisions).toHaveLength(2)
    expect(revisions[0]?.externalRefs).toEqual([])
    expect(revisions[1]?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'company', externalId: COMPANY, displayName: 'Acme Hosting' }])

    const audit = await refAudit(team.workspace.id)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'external_ref.added',
      targetId: added.ref.id,
      details: { recordId: note.id, provider: 'kelpie', objectType: 'company', revision: added.revision },
    })
  })

  it('reads the object type from a pasted Kelpie address', async () => {
    const { team, note } = await connectedWorld('xref-address')

    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', address: `${ADDRESS}/deals/${DEAL}` }))

    expect(added.ref).toMatchObject({ objectType: 'deal', externalId: DEAL, displayName: 'Acme renewal 2027', summary: null })
  })

  it('asks for the object type when a bare id could be more than one kind', async () => {
    const { team, note } = await connectedWorld('xref-ambiguous')

    const outcome = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', address: COMPANY })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'invalid_input' })
  })

  it.each([
    ['an object type the type does not take', { objectType: 'partnership', address: COMPANY }, 'object_type_not_allowed'],
    ['a provider that does not exist', { provider: 'salesforce', address: COMPANY }, 'object_type_not_allowed'],
    ['text that is not an id or an address', { objectType: 'company', address: 'not an id!' }, 'invalid_address'],
    ['an address for another kind than the one chosen', { objectType: 'company', address: `${ADDRESS}/deals/${DEAL}` }, 'invalid_address'],
  ])('refuses %s', async (_label, input, refusal) => {
    const { team, note } = await connectedWorld('xref-refuse')

    const outcome = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', ...input })

    expect(outcome).toMatchObject({ kind: 'refused', refusal })
    expect(await revisionsOf(note.id)).toHaveLength(1)
  })

  it('refuses an item Kelpie does not have, and one when Kelpie cannot answer, changing nothing', async () => {
    const { team, note } = await connectedWorld('xref-missing')
    const input = { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: 'com_MISSING' }

    expect(await serviceWith().add(team.editor, team.workspace.slug, note.id, input)).toMatchObject({ kind: 'refused', refusal: 'external_not_found' })

    const unavailable = await serviceWith({ recordStatus: 503 }).add(team.editor, team.workspace.slug, note.id, { ...input, address: COMPANY })
    expect(unavailable).toMatchObject({ kind: 'refused', refusal: 'external_unavailable', unavailable: { reason: 'kelpie_error' } })
    expect(await revisionsOf(note.id)).toHaveLength(1)
    expect(await refAudit(team.workspace.id)).toHaveLength(0)
  })

  it('refuses when the workspace has no Kelpie connection', async () => {
    const team = await createRecordTeam(database.db, 'xref-unconnected')
    const note = okValue(await testRecordService(database.db).create(team.editor, team.workspace.slug, testNote(team)))

    const outcome = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'not_connected' })
  })

  it('refuses the same item twice', async () => {
    const { team, note } = await connectedWorld('xref-duplicate')
    const first = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const again = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: first.revision, provider: 'kelpie', address: `${ADDRESS}/companies/${COMPANY}` })

    expect(again).toMatchObject({ kind: 'refused', refusal: 'duplicate' })
  })

  it(`refuses more than ${EXTERNAL_REFS_PER_RECORD_MAX} references on one record`, async () => {
    const { team, note } = await connectedWorld('xref-limit')
    const records = Object.fromEntries(Array.from({ length: EXTERNAL_REFS_PER_RECORD_MAX + 1 }, (_, index) => [`companies/com_${index}`, { id: `com_${index}`, name: `Company ${index}` }]))
    let revision = note.revision

    for (let index = 0; index < EXTERNAL_REFS_PER_RECORD_MAX; index += 1) {
      revision = okValue(await serviceWith({ records }).add(team.editor, team.workspace.slug, note.id, { expectedRevision: revision, provider: 'kelpie', objectType: 'company', address: `com_${index}` })).revision
    }

    const over = await serviceWith({ records }).add(team.editor, team.workspace.slug, note.id, { expectedRevision: revision, provider: 'kelpie', objectType: 'company', address: `com_${EXTERNAL_REFS_PER_RECORD_MAX}` })

    expect(over).toMatchObject({ kind: 'refused', refusal: 'too_many' })
  })

  it('answers stale with the record as it is now when the revision named is old', async () => {
    const { team, note } = await connectedWorld('xref-stale')
    const updated = okValue(await testRecordService(database.db).update(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, changes: { title: 'Renamed' } }))

    const outcome = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY })

    expect(outcome).toMatchObject({ kind: 'stale', current: { id: note.id, revision: updated.revision, title: 'Renamed' } })
    expect(await database.db.select().from(externalRef).where(eq(externalRef.recordId, note.id))).toHaveLength(0)
  })

  it('refuses a viewer, and answers not_found to someone outside the workspace', async () => {
    const { team, note } = await connectedWorld('xref-reach')
    const outsider = await recordCaller(database.db, 'xref-outsider')
    const input = { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }

    expect(await serviceWith().add(team.viewer, team.workspace.slug, note.id, input)).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
    expect(await serviceWith().add(outsider, team.workspace.slug, note.id, input)).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(await serviceWith().list(outsider, team.workspace.slug, note.id)).toMatchObject({ kind: 'refused', refusal: 'not_found' })
  })

  it('refuses an archived record', async () => {
    const { team, note } = await connectedWorld('xref-archived')
    const archived = okValue(await testRecordService(database.db).archive(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision }))

    const outcome = await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: archived.revision, provider: 'kelpie', objectType: 'company', address: COMPANY })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'archived' })
  })

  it('refuses every address through a provider that cannot read one, without calling it', async () => {
    const { team, note } = await connectedWorld('xref-no-parse')
    const fake = fakeKelpie({ records: KELPIE_RECORDS })
    const kelpie = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
      client: createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }),
      logger: silentLogger,
      searchBudget: generousSearchBudget(),
      contactsCache: createKelpieContactsCache(() => Date.now()),
    })
    const { parseAddress: _parseAddress, search: _search, ...rest } = kelpie
    const withoutParser: ExternalRefProvider = { ...rest, searchable: false }
    const service = createExternalRefService({
      db: database.db,
      registry: testRecordTypes,
      providers: createExternalRefProviderRegistry([withoutParser]),
      records: testRecordService(database.db),
      logger: silentLogger,
      now: () => new Date(),
    })

    const outcome = await service.add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'invalid_address' })
    expect(fake.calls).toHaveLength(0)
  })

  it('needs a summary and sources from MCP', async () => {
    const { team, note } = await connectedWorld('xref-mcp')
    const agent = { ...team.editor, surface: 'mcp' as const }
    const input = { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }

    expect(await serviceWith().add(agent, team.workspace.slug, note.id, input)).toMatchObject({ kind: 'refused', refusal: 'provenance_required' })
    expect(await serviceWith().add(agent, team.workspace.slug, note.id, { ...input, summary: 'Link the vendor to Kelpie', sources: ['Kelpie'] })).toMatchObject({ kind: 'ok' })
  })
})

describe('removing an external reference', () => {
  it('makes one revision without it and writes one audit entry', async () => {
    const { team, note } = await connectedWorld('xref-remove')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const removed = okValue(await serviceWith().remove(team.editor, team.workspace.slug, note.id, added.ref.id, { expectedRevision: added.revision }))

    expect(removed.revision).toBe(added.revision + 1)
    const revisions = await revisionsOf(note.id)
    expect(revisions).toHaveLength(3)
    expect(revisions[2]?.externalRefs).toEqual([])
    expect((await refAudit(team.workspace.id)).map((entry) => [entry.action, entry.targetId])).toEqual([
      ['external_ref.added', added.ref.id],
      ['external_ref.removed', added.ref.id],
    ])
  })

  it('answers stale on an old revision, and not_found for a reference on another record', async () => {
    const { team, note } = await connectedWorld('xref-remove-stale')
    const other = okValue(await testRecordService(database.db).create(team.editor, team.workspace.slug, testNote(team, { title: `Other ${randomUUID()}` })))
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    expect(await serviceWith().remove(team.editor, team.workspace.slug, note.id, added.ref.id, { expectedRevision: note.revision })).toMatchObject({ kind: 'stale' })
    expect(await serviceWith().remove(team.editor, team.workspace.slug, other.id, added.ref.id, { expectedRevision: other.revision })).toMatchObject({
      kind: 'refused',
      refusal: 'not_found',
    })
    expect(await serviceWith().remove(team.viewer, team.workspace.slug, note.id, added.ref.id, { expectedRevision: added.revision })).toMatchObject({
      kind: 'refused',
      refusal: 'forbidden',
    })
  })
})

describe('removing an external reference from an archived record', () => {
  it('refuses, and keeps the reference', async () => {
    const { team, note } = await connectedWorld('xref-remove-archived')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    const archived = okValue(await testRecordService(database.db).archive(team.editor, team.workspace.slug, note.id, { expectedRevision: added.revision }))

    const outcome = await serviceWith().remove(team.editor, team.workspace.slug, note.id, added.ref.id, { expectedRevision: archived.revision })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'archived' })
    expect(await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))).toHaveLength(1)
  })
})

describe('refreshing an external reference', () => {
  it('updates the snapshot with no revision and no audit entry', async () => {
    const { team, note } = await connectedWorld('xref-refresh')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    const renamed = { records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Cloud', summary: 'Renamed' } } }

    const refreshed = okValue(await serviceWith(renamed).refresh(team.editor, team.workspace.slug, note.id, added.ref.id))

    expect(refreshed).toMatchObject({ result: 'refreshed', ref: { displayName: 'Acme Cloud', summary: 'Renamed', goneAt: null } })
    const [stored] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))
    expect(stored?.source).toBe(FAKE_KELPIE_WORKSPACE.id)
    expect(await revisionsOf(note.id)).toHaveLength(2)
    expect(await refAudit(team.workspace.id)).toHaveLength(1)
  })

  it('marks an item Kelpie no longer has as gone, keeps it, and clears the mark when it comes back', async () => {
    const { team, note } = await connectedWorld('xref-gone')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const gone = okValue(await serviceWith({ records: {} }).refresh(team.editor, team.workspace.slug, note.id, added.ref.id))

    expect(gone.result).toBe('gone')
    expect(gone.ref.goneAt).not.toBeNull()
    expect(gone.ref.displayName).toBe('Acme Hosting')
    expect(await revisionsOf(note.id)).toHaveLength(2)

    const later = testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), clientFor({ records: {} }), () => new Date(Date.now() + 86_400_000))
    const stillGone = okValue(await later.refresh(team.editor, team.workspace.slug, note.id, added.ref.id))
    expect(stillGone).toMatchObject({ result: 'gone', ref: { goneAt: gone.ref.goneAt } })

    const back = okValue(await serviceWith().refresh(team.editor, team.workspace.slug, note.id, added.ref.id))
    expect(back).toMatchObject({ result: 'refreshed', ref: { goneAt: null } })
  })

  it('changes nothing when Kelpie cannot answer', async () => {
    const { team, note } = await connectedWorld('xref-refresh-down')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    const [before] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))

    const outcome = await serviceWith({ recordStatus: 429 }).refresh(team.editor, team.workspace.slug, note.id, added.ref.id)

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'external_unavailable', unavailable: { reason: 'rate_limited' } })
    const [after] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))
    expect(after).toEqual(before)
  })

  it('refuses a viewer', async () => {
    const { team, note } = await connectedWorld('xref-refresh-viewer')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    expect(await serviceWith().refresh(team.viewer, team.workspace.slug, note.id, added.ref.id)).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
  })
})

describe('the stage of a referenced item (VEL-560)', () => {
  const STAGE = 'stg_01J8ZQ3R9V6Z'
  const LATER_STAGE = 'stg_01J8ZQ3R9V7A'
  const staged = (stageId: string) => ({
    records: { [`deals/${DEAL}`]: { id: DEAL, name: 'Acme renewal 2027', stage_id: stageId } },
    stages: { [STAGE]: { id: STAGE, label: 'Proposal sent' }, [LATER_STAGE]: { id: LATER_STAGE, label: 'Won' } },
  })

  it('stores the stage on add, keeps it out of the revision, and updates it on refresh with no revision or audit entry', async () => {
    const { team, note } = await connectedWorld('xref-stage')

    const added = okValue(await serviceWith(staged(STAGE)).add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', address: `${ADDRESS}/deals/${DEAL}` }))

    expect(added.ref.status).toBe('Proposal sent')
    const [stored] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))
    expect(stored?.status).toBe('Proposal sent')
    expect((await revisionsOf(note.id))[1]?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'deal', externalId: DEAL, displayName: 'Acme renewal 2027' }])

    const refreshed = okValue(await serviceWith(staged(LATER_STAGE)).refresh(team.editor, team.workspace.slug, note.id, added.ref.id))

    expect(refreshed).toMatchObject({ result: 'refreshed', ref: { status: 'Won' } })
    expect(okValue(await serviceWith({}).list(team.viewer, team.workspace.slug, note.id)).refs.map((ref) => ref.status)).toEqual(['Won'])
    expect(await revisionsOf(note.id)).toHaveLength(2)
    expect(await refAudit(team.workspace.id)).toHaveLength(1)
  })

  it('refuses an add, and changes nothing on refresh, when the stage cannot be read', async () => {
    const { team, note } = await connectedWorld('xref-stage-down')
    const added = okValue(await serviceWith(staged(STAGE)).add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', address: `${ADDRESS}/deals/${DEAL}` }))
    const [before] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))

    const refresh = await serviceWith({ ...staged(LATER_STAGE), stageStatus: 403 }).refresh(team.editor, team.workspace.slug, note.id, added.ref.id)

    expect(refresh).toMatchObject({ kind: 'refused', refusal: 'external_unavailable', unavailable: { reason: 'missing_scope' } })
    const [after] = await database.db.select().from(externalRef).where(eq(externalRef.id, added.ref.id))
    expect(after).toEqual(before)
    expect(after?.status).toBe('Proposal sent')

    const other = await connectedWorld('xref-stage-add-down')
    const refusedAdd = await serviceWith({ ...staged(STAGE), stageStatus: 503 }).add(other.team.editor, other.team.workspace.slug, other.note.id, {
      expectedRevision: other.note.revision,
      provider: 'kelpie',
      address: `${ADDRESS}/deals/${DEAL}`,
    })

    expect(refusedAdd).toMatchObject({ kind: 'refused', refusal: 'external_unavailable', unavailable: { reason: 'kelpie_error' } })
    expect(await revisionsOf(other.note.id)).toHaveLength(1)
  })

  it('refuses a stage longer than the stored limit at the database', async () => {
    const { team, note } = await connectedWorld('xref-stage-check')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    await expect(database.db.update(externalRef).set({ status: 's'.repeat(101) }).where(eq(externalRef.id, added.ref.id))).rejects.toThrow()
    await expect(database.db.update(externalRef).set({ status: '' }).where(eq(externalRef.id, added.ref.id))).rejects.toThrow()
    await database.db.update(externalRef).set({ status: 's'.repeat(100) }).where(eq(externalRef.id, added.ref.id))
  })
})

describe('reading external references', () => {
  it('reads the stored snapshot without calling Kelpie, in the list, on the record and in the record list', async () => {
    const { team, note } = await connectedWorld('xref-offline')
    okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    const unreachable = createKelpieClient({ fetch: () => Promise.reject(new TypeError('fetch failed')), timeoutMs: 1_000 })
    const offline = testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), unreachable)

    const listed = okValue(await offline.list(team.viewer, team.workspace.slug, note.id))

    expect(listed.refs).toMatchObject([{ displayName: 'Acme Hosting', goneAt: null }])
    expect(listed.declared.map((declared) => declared.objectType)).toEqual(['company', 'deal'])

    const page = okValue(await testRecordService(database.db).list(team.viewer, team.workspace.slug, { type: 'test_note' }))
    expect(page.externalRefs.get(note.id)).toEqual([{ provider: 'kelpie', objectType: 'company', displayName: 'Acme Hosting', gone: false }])
  })

  it('never puts the key in any answer', async () => {
    const { team, note } = await connectedWorld('xref-key')
    const answers = [
      await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }),
      await serviceWith({ recordStatus: 401 }).add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision + 1, provider: 'kelpie', objectType: 'deal', address: DEAL }),
      await serviceWith().list(team.editor, team.workspace.slug, note.id),
    ]

    for (const answer of answers) {
      expect(JSON.stringify(answer)).not.toContain(KEY)
    }

    const stored = await database.db.select().from(externalRef).where(eq(externalRef.recordId, note.id))
    expect(JSON.stringify(stored)).not.toContain(KEY)
  })
})

describe('reverting a record with external references', () => {
  it('leaves the references as they are, and the new revision holds them', async () => {
    const { team, note } = await connectedWorld('xref-revert')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const reverted = okValue(await testRecordService(database.db).revert(team.editor, team.workspace.slug, note.id, { expectedRevision: added.revision, toRevision: 1 }))

    expect(okValue(await serviceWith().list(team.editor, team.workspace.slug, note.id)).refs.map((ref) => ref.id)).toEqual([added.ref.id])
    const revisions = await revisionsOf(note.id)
    expect(revisions.at(-1)?.revision).toBe(reverted.revision)
    expect(revisions.at(-1)?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'company', externalId: COMPANY, displayName: 'Acme Hosting' }])
  })
})

describe('other record writes with external references', () => {
  const HELD = [{ provider: 'kelpie', objectType: 'company', externalId: COMPANY, displayName: 'Acme Hosting' }]

  it('carries the references into the revision an update, an archive and a restore each make', async () => {
    const { team, note } = await connectedWorld('xref-carry')
    const records = testRecordService(database.db)
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const updated = okValue(await records.update(team.editor, team.workspace.slug, note.id, { expectedRevision: added.revision, changes: { body: 'Changed' } }))
    const archived = okValue(await records.archive(team.editor, team.workspace.slug, note.id, { expectedRevision: updated.revision }))
    const restored = okValue(await records.restore(team.editor, team.workspace.slug, note.id, { expectedRevision: archived.revision }))

    const revisions = await revisionsOf(note.id)
    expect(revisions.map((revision) => revision.revision)).toEqual([1, added.revision, updated.revision, archived.revision, restored.revision])

    for (const revision of revisions.slice(2)) {
      expect(revision.externalRefs).toEqual(HELD)
    }
  })
})

describe('searching for an item to reference (VEL-558)', () => {
  const SEARCH_ITEMS = {
    company: [
      { id: COMPANY, title: 'Acme Hosting', subtitle: 'acme.example', snippet: 'Our hosting provider' },
      { id: 'com_01J8ZQ3R9V6Z', title: 'Acme Holdings', subtitle: null, snippet: null },
    ],
  }
  const search = { provider: 'kelpie', objectType: 'company', query: '  acme  ' }

  function searchService(options: FakeKelpieOptions = { records: KELPIE_RECORDS, searchItems: SEARCH_ITEMS }) {
    const fake = fakeKelpie(options)
    const service = testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))

    return { fake, service }
  }

  it('finds items by name, trims the query, and marks the one the record already points at', async () => {
    const { team, note } = await connectedWorld('xsearch-found')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    const { fake, service } = searchService()

    const found = okValue(await service.search(team.editor, team.workspace.slug, note.id, search))

    expect(found).toEqual({
      items: [
        { externalId: COMPANY, displayName: 'Acme Hosting', description: 'acme.example', detail: 'Our hosting provider', alreadyLinked: true },
        { externalId: 'com_01J8ZQ3R9V6Z', displayName: 'Acme Holdings', description: null, detail: null, alreadyLinked: false },
      ],
      createUrl: `${ADDRESS}/companies`,
    })
    expect(new URL(fake.calls[0]?.url ?? '').searchParams.get('q')).toBe('acme')
    expect(new URL(fake.calls[0]?.url ?? '').searchParams.get('limit')).toBe('10')
    expect(added.revision).toBe(note.revision + 1)
  })

  it('stores nothing: no reference, revision or audit entry', async () => {
    const { team, note } = await connectedWorld('xsearch-reads')

    okValue(await searchService().service.search(team.owner, team.workspace.slug, note.id, search))

    expect(await database.db.select().from(externalRef).where(eq(externalRef.recordId, note.id))).toHaveLength(0)
    expect(await revisionsOf(note.id)).toHaveLength(1)
    expect(await refAudit(team.workspace.id)).toHaveLength(0)
  })

  it('refuses a viewer, and answers not_found to someone outside the workspace, without calling Kelpie', async () => {
    const { team, note } = await connectedWorld('xsearch-reach')
    const outsider = await recordCaller(database.db, 'xsearch-outsider')
    const { fake, service } = searchService()

    expect(await service.search(team.viewer, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
    expect(await service.search(outsider, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(await service.search(team.editor, team.workspace.slug, randomUUID(), search)).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses an archived record', async () => {
    const { team, note } = await connectedWorld('xsearch-archived')
    okValue(await testRecordService(database.db).archive(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision }))
    const { fake, service } = searchService()

    expect(await service.search(team.editor, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', refusal: 'archived' })
    expect(fake.calls).toHaveLength(0)
  })

  it.each([
    ['an object type the record’s type does not take', { objectType: 'partnership' }, 'object_type_not_allowed'],
    ['a provider that does not exist', { provider: 'salesforce' }, 'object_type_not_allowed'],
    ['a query of one character', { query: ' a ' }, 'invalid_input'],
    ['a blank query', { query: '   ' }, 'invalid_input'],
    ['a query over 200 characters', { query: 'a'.repeat(201) }, 'invalid_input'],
    ['a query holding a NUL', { query: 'ac\u0000me' }, 'invalid_input'],
    ['an object type that is not a name', { objectType: 'Company!' }, 'invalid_input'],
  ])('refuses %s, without calling Kelpie', async (_label, change, refusal) => {
    const { team, note } = await connectedWorld('xsearch-refuse')
    const { fake, service } = searchService()

    expect(await service.search(team.editor, team.workspace.slug, note.id, { ...search, ...change })).toMatchObject({ kind: 'refused', refusal })
    expect(fake.calls).toHaveLength(0)
  })

  it('takes a query of exactly 200 characters', async () => {
    const { team, note } = await connectedWorld('xsearch-longest')

    expect((await searchService().service.search(team.editor, team.workspace.slug, note.id, { ...search, query: 'a'.repeat(200) })).kind).toBe('ok')
  })

  it('answers not_connected for a workspace with no Kelpie connection', async () => {
    const team = await createRecordTeam(database.db, 'xsearch-unconnected')
    const note = okValue(await testRecordService(database.db).create(team.editor, team.workspace.slug, testNote(team, { title: `Note ${randomUUID()}` })))

    expect(await searchService().service.search(team.editor, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', refusal: 'not_connected' })
  })

  it('answers external_unavailable with Kelpie’s reason when Kelpie cannot answer', async () => {
    const { team, note } = await connectedWorld('xsearch-down')

    expect(await searchService({ searchStatus: 503 }).service.search(team.editor, team.workspace.slug, note.id, search)).toMatchObject({
      kind: 'refused',
      refusal: 'external_unavailable',
      unavailable: { reason: 'kelpie_error' },
    })
  })

  it('gives each person one share of the workspace’s searches, however many credentials they hold', async () => {
    const { team, note } = await connectedWorld('xsearch-share')
    const budget = createSearchBudget({ perWindow: 100, perCallerPerWindow: 2, now: () => 0 })
    const fake = fakeKelpie({ searchItems: SEARCH_ITEMS })
    const service = testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }), () => new Date(), budget)
    const keys = testApiKeyService(database.db)
    const first = okValue(await keys.createMine(team.editor, { name: 'Picker key', role: 'editor' }))
    const second = okValue(await keys.createMine(team.editor, { name: 'Second picker key', role: 'editor' }))
    const keyCaller = (keyId: string) => ({ actor: { kind: 'api_key', key: { keyId, accountId: team.editor.actor.account.id, role: 'editor' } }, surface: 'api' }) as const

    expect((await service.search(team.editor, team.workspace.slug, note.id, search)).kind).toBe('ok')
    expect((await service.search(keyCaller(first.key.id), team.workspace.slug, note.id, search)).kind).toBe('ok')
    // The editor's second key draws on the same share, which the session and first key have used.
    expect(await service.search(keyCaller(second.key.id), team.workspace.slug, note.id, search)).toMatchObject({
      kind: 'refused',
      refusal: 'external_unavailable',
      unavailable: { reason: 'rate_limited' },
    })
    expect(await service.search(team.editor, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', unavailable: { reason: 'rate_limited' } })
    expect((await service.search(team.owner, team.workspace.slug, note.id, search)).kind).toBe('ok')
    expect(fake.calls).toHaveLength(3)
  })

  it('refuses a provider that cannot search', async () => {
    const { team, note } = await connectedWorld('xsearch-unsupported')
    const kelpie = createKelpieProvider({
      db: database.db,
      cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
      client: createKelpieClient({ fetch: fakeKelpie({}).fetch, timeoutMs: 1_000 }),
      logger: silentLogger,
      searchBudget: generousSearchBudget(),
      contactsCache: createKelpieContactsCache(() => Date.now()),
    })
    const { search: _search, ...rest } = kelpie
    const withoutSearch: ExternalRefProvider = { ...rest, searchable: false }
    const service = createExternalRefService({
      db: database.db,
      registry: testRecordTypes,
      providers: createExternalRefProviderRegistry([withoutSearch]),
      records: testRecordService(database.db),
      logger: silentLogger,
      now: () => new Date(),
    })

    expect(await service.search(team.editor, team.workspace.slug, note.id, search)).toMatchObject({ kind: 'refused', refusal: 'search_not_supported' })
  })
})

describe('listing the contacts of a reference (VEL-559)', () => {
  const PERSON = 'per_01J8ZQ3R9V6Y'
  const people = { people: [{ id: PERSON, name: 'Dana Smith', email: 'dana@acme.example' }], positions: [{ person_id: PERSON, title: 'CTO' }] }

  it('lists the people at a company reference for any role that reads the record, and writes nothing', async () => {
    const { team, note } = await connectedWorld('xcon-list')
    const added = okValue(await serviceWith({ records: KELPIE_RECORDS, ...people }).add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    for (const caller of [team.editor, team.viewer]) {
      expect(okValue(await serviceWith({ records: KELPIE_RECORDS, ...people }).contacts(caller, team.workspace.slug, note.id, added.ref.id))).toEqual({
        contacts: [{ externalId: PERSON, name: 'Dana Smith', email: 'dana@acme.example', titles: ['CTO'], url: `${ADDRESS}/people/${PERSON}` }],
        truncated: false,
      })
    }

    expect(await revisionsOf(note.id)).toHaveLength(2)
    expect(await refAudit(team.workspace.id)).toHaveLength(1)
  })

  it('answers contacts_not_supported for a deal, and not_found for a reference the record does not hold', async () => {
    const { team, note } = await connectedWorld('xcon-deal')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'deal', address: DEAL }))

    expect(await serviceWith().contacts(team.editor, team.workspace.slug, note.id, added.ref.id)).toMatchObject({ kind: 'refused', refusal: 'contacts_not_supported' })
    expect(await serviceWith().contacts(team.editor, team.workspace.slug, note.id, randomUUID())).toMatchObject({ kind: 'refused', refusal: 'not_found' })
  })

  it('answers external_unavailable with Kelpie’s reason, and never with the key', async () => {
    const { team, note } = await connectedWorld('xcon-down')
    const added = okValue(await serviceWith().add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const outcome = await serviceWith({ records: KELPIE_RECORDS, contactsStatus: 429 }).contacts(team.editor, team.workspace.slug, note.id, added.ref.id)

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'external_unavailable', unavailable: { reason: 'rate_limited' } })
    expect(JSON.stringify(outcome)).not.toContain(KEY)
  })
})

describe('the references a record may hold of one kind (VEL-559)', () => {
  const COMPANY_TWO = 'com_01J8ZQ3R9V7A'
  const limitedTypes = createRecordTypeRegistry(
    [{ ...TEST_NOTE_TYPE, externalRefs: [{ provider: 'kelpie', objectType: 'company', label: 'Kelpie company', limit: 1 }] }],
    [KELPIE_PROVIDER_DECLARATION],
  )

  it('refuses a second reference of a kind whose type allows one, and keeps the first', async () => {
    const { team, note } = await connectedWorld('xref-kind-limit')
    const limited = testExternalRefService(database.db, limitedTypes, testRecordService(database.db), clientFor({ records: { ...KELPIE_RECORDS, [`companies/${COMPANY_TWO}`]: { id: COMPANY_TWO, name: 'Second Host' } } }))
    const first = okValue(await limited.add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))

    const second = await limited.add(team.editor, team.workspace.slug, note.id, { expectedRevision: first.revision, provider: 'kelpie', objectType: 'company', address: COMPANY_TWO })

    expect(second).toMatchObject({ kind: 'refused', refusal: 'too_many_of_kind' })
    expect(await revisionsOf(note.id)).toHaveLength(2)
  })
})
