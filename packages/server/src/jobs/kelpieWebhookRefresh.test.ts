import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { externalRef, recordRevision } from '../db/schema/index.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import type { RecordView } from '../services/records.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, testExternalRefService, testKelpieService } from '../testing/kelpie.ts'
import type { FakeKelpie, FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, testNote, testRecordService, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { KELPIE_RETRYABLE_REASONS, KelpieRefreshUnavailableError, kelpieWebhookRefreshDataSchema, kelpieWebhookRefreshJob, refreshKelpieItem } from './kelpieWebhookRefresh.ts'

/**
 * Refreshing every reference to one Kelpie item after a webhook said it
 * changed (VEL-562, ADR-0028), against real Postgres and a fake Kelpie.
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
const COMPANY = 'com_01J8ZQ3R9V6Z'
const ORIGINAL = { records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting', summary: 'Our hosting provider' } } }
const RENAMED = { records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Cloud', summary: 'Renamed' } } }

function serviceOver(fake: FakeKelpie): ExternalRefService {
  return testExternalRefService(database.db, testRecordTypes, testRecordService(database.db), createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }))
}

function serviceWith(options: FakeKelpieOptions): ExternalRefService {
  return serviceOver(fakeKelpie(options))
}

/** A connected team with `notes` notes, each pointing at the company. */
async function teamPointingAtCompany(label: string, notes = 1): Promise<{ readonly team: RecordTeam; readonly refIds: readonly string[]; readonly notes: readonly RecordView[] }> {
  const team = await createRecordTeam(database.db, label)
  const connected = await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(team.owner, team.workspace.slug, {
    baseUrl: ADDRESS,
    apiKey: KEY,
  })
  expect(connected.kind).toBe('ok')

  const made: RecordView[] = []
  const refIds: string[] = []

  for (let index = 0; index < notes; index += 1) {
    const note = okValue(await testRecordService(database.db).create(team.editor, team.workspace.slug, testNote(team, { title: `Note ${randomUUID()}` })))
    const added = okValue(await serviceWith(ORIGINAL).add(team.editor, team.workspace.slug, note.id, { expectedRevision: note.revision, provider: 'kelpie', objectType: 'company', address: COMPANY }))
    made.push(note)
    refIds.push(added.ref.id)
  }

  return { team, refIds, notes: made }
}

async function storedRef(id: string) {
  const [row] = await database.db.select().from(externalRef).where(eq(externalRef.id, id))

  return row
}

function jobData(team: RecordTeam) {
  return { workspaceId: team.workspace.id, objectType: 'company', externalId: COMPANY, source: FAKE_KELPIE_WORKSPACE.id }
}

describe('refreshing the references to one Kelpie item', () => {
  it('gives every reference to the item in the workspace the new snapshot, with one read from Kelpie and no revision', async () => {
    const { team, refIds, notes } = await teamPointingAtCompany('hook-refresh-many', 2)
    const fake = fakeKelpie(RENAMED)

    await refreshKelpieItem({ externalRefs: serviceOver(fake), logger: silentLogger }, jobData(team))

    for (const id of refIds) {
      expect(await storedRef(id)).toMatchObject({ displayName: 'Acme Cloud', summary: 'Renamed', goneAt: null })
    }
    expect(fake.calls.filter((call) => call.url.includes(`/companies/${COMPANY}`))).toHaveLength(1)
    const revisions = await database.db.select().from(recordRevision).where(eq(recordRevision.recordId, notes[0]?.id ?? ''))
    expect(revisions).toHaveLength(2)
  })

  it('reports how many references changed', async () => {
    const { team } = await teamPointingAtCompany('hook-refresh-count', 2)

    expect(await serviceWith(RENAMED).refreshItem({ ...jobData(team), provider: 'kelpie' })).toEqual({ kind: 'refreshed', result: 'refreshed', count: 2 })
  })

  it('marks the references gone when Kelpie no longer has the item, and keeps their snapshot', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-gone')

    await refreshKelpieItem({ externalRefs: serviceWith({ records: {} }), logger: silentLogger }, jobData(team))

    const ref = await storedRef(refIds[0] ?? '')
    expect(ref?.goneAt).not.toBeNull()
    expect(ref?.displayName).toBe('Acme Hosting')
  })

  it('leaves another workspace’s reference to the same item alone', async () => {
    const { team } = await teamPointingAtCompany('hook-refresh-mine')
    const other = await teamPointingAtCompany('hook-refresh-theirs')

    await refreshKelpieItem({ externalRefs: serviceWith(RENAMED), logger: silentLogger }, jobData(team))

    expect(await storedRef(other.refIds[0] ?? '')).toMatchObject({ displayName: 'Acme Hosting' })
  })

  it('leaves a reference from another Kelpie workspace alone', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-source', 2)
    await database.db
      .update(externalRef)
      .set({ source: 'kws_other' })
      .where(eq(externalRef.id, refIds[1] ?? ''))

    await refreshKelpieItem({ externalRefs: serviceWith(RENAMED), logger: silentLogger }, jobData(team))

    expect(await storedRef(refIds[0] ?? '')).toMatchObject({ displayName: 'Acme Cloud' })
    expect(await storedRef(refIds[1] ?? '')).toMatchObject({ displayName: 'Acme Hosting' })
  })

  it('throws when Kelpie cannot answer, so the job is tried again, and changes nothing', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-down')
    const before = await storedRef(refIds[0] ?? '')

    await expect(refreshKelpieItem({ externalRefs: serviceWith({ recordStatus: 429 }), logger: silentLogger }, jobData(team))).rejects.toBeInstanceOf(KelpieRefreshUnavailableError)
    expect(await storedRef(refIds[0] ?? '')).toEqual(before)
  })

  it.each([401, 403])('drops the job without a retry when Kelpie answers %i, which a retry cannot clear, and changes nothing', async (status) => {
    const { team, refIds } = await teamPointingAtCompany(`hook-refresh-permanent-${status}`)
    const before = await storedRef(refIds[0] ?? '')

    await expect(refreshKelpieItem({ externalRefs: serviceWith({ recordStatus: status }), logger: silentLogger }, jobData(team))).resolves.toBeUndefined()
    expect(await storedRef(refIds[0] ?? '')).toEqual(before)
  })

  it('drops the job without a retry when the connection now reaches another Kelpie workspace', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-source-changed')
    // The reference was made while the connection reached another Kelpie workspace.
    await database.db
      .update(externalRef)
      .set({ source: 'kws_other' })
      .where(eq(externalRef.id, refIds[0] ?? ''))
    const service = serviceWith(RENAMED)

    expect(await service.refreshItem({ ...jobData(team), source: 'kws_other', provider: 'kelpie' })).toEqual({ kind: 'unavailable', reason: 'source_changed' })
    await expect(refreshKelpieItem({ externalRefs: serviceWith(RENAMED), logger: silentLogger }, { ...jobData(team), source: 'kws_other' })).resolves.toBeUndefined()
    expect(await storedRef(refIds[0] ?? '')).toMatchObject({ displayName: 'Acme Hosting' })
  })

  it.each(['rate_limited', 'kelpie_error', 'timed_out', 'unreachable'])('retries %s', (reason) => {
    expect(KELPIE_RETRYABLE_REASONS.has(reason)).toBe(true)
  })

  it('asks Kelpie nothing when no reference names the item', async () => {
    const team = await createRecordTeam(database.db, 'hook-refresh-none')
    await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: KEY })
    const fake = fakeKelpie(RENAMED)

    expect(await serviceOver(fake).refreshItem({ ...jobData(team), provider: 'kelpie' })).toEqual({ kind: 'no_references' })
    expect(fake.calls).toEqual([])
  })

  it('ends without a retry when the workspace has disconnected', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-disconnected')
    await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).disconnect(team.owner, team.workspace.slug)

    await expect(refreshKelpieItem({ externalRefs: serviceWith(RENAMED), logger: silentLogger }, jobData(team))).resolves.toBeUndefined()
    expect(await storedRef(refIds[0] ?? '')).toMatchObject({ displayName: 'Acme Hosting' })
  })

  it('answers not_supported for a kind of item Kelpie references do not take', async () => {
    const { team } = await teamPointingAtCompany('hook-refresh-kind')

    expect(await serviceWith(RENAMED).refreshItem({ ...jobData(team), objectType: 'person', provider: 'kelpie' })).toEqual({ kind: 'not_supported' })
  })

  it('is safe to run twice', async () => {
    const { team, refIds } = await teamPointingAtCompany('hook-refresh-twice')
    const dependencies = { externalRefs: serviceWith(RENAMED), logger: silentLogger }

    await refreshKelpieItem(dependencies, jobData(team))
    await refreshKelpieItem(dependencies, jobData(team))

    expect(await storedRef(refIds[0] ?? '')).toMatchObject({ displayName: 'Acme Cloud', goneAt: null })
  })
})

describe('the webhook refresh job', () => {
  it('reads only the four fields the route queues', () => {
    expect(kelpieWebhookRefreshDataSchema.safeParse({ workspaceId: 'ws_1', objectType: 'company', externalId: COMPANY, source: 'kws_1' }).success).toBe(true)
    expect(kelpieWebhookRefreshDataSchema.safeParse({ workspaceId: 'ws_1' }).success).toBe(false)
    expect(kelpieWebhookRefreshDataSchema.safeParse({ workspaceId: 'ws_1', objectType: 'company', externalId: COMPANY, source: 'kws_1', extra: true }).success).toBe(false)
  })

  it('retries with backoff', () => {
    const job = kelpieWebhookRefreshJob({ externalRefs: serviceWith(RENAMED), logger: silentLogger })

    expect(job.queue).toMatchObject({ retryLimit: 4, retryBackoff: true })
  })
})
