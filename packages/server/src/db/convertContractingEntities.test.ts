import { randomUUID } from 'node:crypto'

import { asc, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createRecordService } from '../services/records.ts'
import type { RecordService } from '../services/records.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, ensureTestContractingEntity, okValue, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import {
  convertLegacyContractingEntities,
  describeContractingEntityConversion,
  MissingContractingEntityError,
  UnmappedContractingEntityError,
} from './convertContractingEntities.ts'
import { insertExternalRef } from './externalRefWrites.ts'
import { contractingEntity, record, recordRevision, tag } from './schema/index.ts'
import { describeContractingEntitySeedOutcome, seedContractingEntities } from './seedContractingEntities.ts'

/**
 * `make seed`'s contracting entity steps (ADR-0025), against real Postgres:
 * the starter entries, and the conversion of records written before the
 * list was data.
 *
 * The conversion reads every record in the database. Only this file writes
 * records in the old form, and each test converts or removes its own, so
 * none is left for the next.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function freshKey(label: string): string {
  return `${label}_${randomUUID().replaceAll('-', '')}`
}

/** A vendor and a policy page made the current way, then rewritten in place to the old form, as a record from before ADR-0025 is. */
async function legacyRecords(team: RecordTeam, vendorValue: string, pageValue: string): Promise<{ readonly vendorId: string; readonly pageId: string }> {
  const service = records()
  // Ids sort one way and names the other, so a revision that ordered tags by id would differ.
  const tagIds = [`a-${randomUUID()}`, `b-${randomUUID()}`]
  await database.db.insert(tag).values([
    { id: tagIds[0] ?? '', workspaceId: team.workspace.id, name: `Zeta ${randomUUID()}` },
    { id: tagIds[1] ?? '', workspaceId: team.workspace.id, name: `Alpha ${randomUUID()}` },
  ])
  const vendor = okValue(
    await service.create(team.editor, team.workspace.slug, {
      type: 'vendor',
      title: `Legacy vendor ${randomUUID()}`,
      status: 'active',
      ownerId: team.person.id,
      body: '',
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
      classification: 'internal',
      tagIds,
    }),
  )
  const page = okValue(
    await service.create(team.editor, team.workspace.slug, {
      type: 'page',
      title: `Legacy policy ${randomUUID()}`,
      status: 'published',
      ownerId: team.person.id,
      body: '# Policy',
      fields: { kind: 'policy', appliesTo: [TEST_CONTRACTING_ENTITY] },
      classification: 'internal',
    }),
  )

  await database.db.update(record).set({ fields: { contractingEntity: vendorValue, renewalDate: '2027-07-01' } }).where(eq(record.id, vendor.id))
  await database.db.update(record).set({ fields: { kind: 'policy', appliesTo: pageValue } }).where(eq(record.id, page.id))
  return { vendorId: vendor.id, pageId: page.id }
}

/** Entries for these keys, archived when asked, as the starters or an admin would make them. */
async function addEntries(keys: readonly string[], archived = false): Promise<void> {
  await database.db.insert(contractingEntity).values(keys.map((key) => ({ id: randomUUID(), key, name: `Entry ${key}`, archivedAt: archived ? new Date() : null })))
}

async function fieldsOf(id: string): Promise<unknown> {
  const [row] = await database.db.select({ fields: record.fields, revision: record.revision }).from(record).where(eq(record.id, id))

  return row
}

describe('seedContractingEntities', () => {
  it('creates missing starters by key with an operator audit entry, leaves existing ones as they are, and reports a name in use', async () => {
    const fresh = freshKey('starter')
    const kept = freshKey('kept')
    const clashing = freshKey('clash')
    const takenName = `Taken ${randomUUID()}`
    const keptId = randomUUID()
    await database.db.insert(contractingEntity).values([
      { id: keptId, key: kept, name: `Renamed by an admin ${kept}`, archivedAt: new Date() },
      { id: randomUUID(), key: freshKey('holder'), name: takenName },
    ])

    const starters = [
      { key: fresh, name: `Fresh ${fresh}` },
      { key: kept, name: `Starter ${kept}` },
      { key: clashing, name: takenName.toUpperCase() },
    ]
    const outcome = await seedContractingEntities(database.db, starters)

    expect(outcome).toEqual({ created: [fresh], nameTaken: [clashing] })
    const rows = await database.db.select().from(contractingEntity).where(inArray(contractingEntity.key, [fresh, kept, clashing]))
    expect(rows.map((row) => [row.key, row.name, row.archivedAt === null]).sort()).toEqual(
      [
        [fresh, `Fresh ${fresh}`, true],
        [kept, `Renamed by an admin ${kept}`, false],
      ].sort(),
    )
    const freshRow = rows.find((row) => row.key === fresh)
    expect(await auditEntriesAbout(database.db, freshRow?.id ?? '')).toMatchObject([
      { action: 'contracting_entity.created', actorKind: 'operator', surface: 'cli', workspaceId: null, details: { key: fresh } },
    ])
    expect(await auditEntriesAbout(database.db, keptId)).toEqual([])
    expect(describeContractingEntitySeedOutcome(outcome)).toContain(clashing)

    expect(await seedContractingEntities(database.db, starters)).toEqual({ created: [], nameTaken: [clashing] })
  })
})

describe('convertLegacyContractingEntities', () => {
  it('turns each old value into its keys with a revision by the operator on the CLI, and changes nothing when run again', async () => {
    const team = await createRecordTeam(database.db, 'convert')
    const one = freshKey('one')
    const two = freshKey('two')
    const legacy = { [`old_${one}`]: [one], [`both_${one}`]: [one, two] }
    await addEntries([one])
    // An archived entry still names its key, so a record may be converted to it.
    await addEntries([two], true)
    const { vendorId, pageId } = await legacyRecords(team, `both_${one}`, `old_${one}`)
    const now = new Date()
    await insertExternalRef(database.db, {
      id: randomUUID(),
      recordId: vendorId,
      workspaceId: team.workspace.id,
      provider: 'kelpie',
      objectType: 'company',
      externalId: 'com_CONVERT',
      source: 'kelpie-ws-convert',
      displayName: 'Acme Hosting',
      summary: null,
      url: 'https://au.kelpiecrm.com/companies/com_CONVERT',
      goneAt: null,
      refreshedAt: now,
      createdAt: now,
      createdBy: null,
    })

    const outcome = await convertLegacyContractingEntities(database.db, legacy)

    expect([...outcome.converted].sort()).toEqual([vendorId, pageId].sort())
    expect(await fieldsOf(vendorId)).toEqual({ fields: { contractingEntities: [one, two], renewalDate: '2027-07-01' }, revision: 2 })
    expect(await fieldsOf(pageId)).toEqual({ fields: { kind: 'policy', appliesTo: [one] }, revision: 2 })

    const [created, revision] = await database.db
      .select()
      .from(recordRevision)
      .where(eq(recordRevision.recordId, vendorId))
      .orderBy(asc(recordRevision.revision))
    // The same tags in the same order as the record service wrote them, so a comparison shows no tag change.
    expect(revision?.tags).toEqual(created?.tags)
    expect(revision).toMatchObject({ actorKind: 'operator', actorAccountId: null, surface: 'cli', fields: { contractingEntities: [one, two], renewalDate: '2027-07-01' } })
    expect(revision?.summary).toContain('ADR-0025')
    // The conversion keeps the vendor's references, so its history shows none removed.
    expect(revision?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'company', externalId: 'com_CONVERT', displayName: 'Acme Hosting' }])
    expect((await auditEntriesAbout(database.db, vendorId)).filter((entry) => entry.surface === 'cli')).toMatchObject([
      { action: 'record.updated', actorKind: 'operator', details: { revision: 2 } },
    ])

    const again = await convertLegacyContractingEntities(database.db, legacy)
    expect(again.converted).toEqual([])
    expect(describeContractingEntityConversion(again)).toContain('Nothing changed')
    expect(await fieldsOf(vendorId)).toMatchObject({ revision: 2 })
  })

  it('stops before writing anything when a value has no mapping, naming the record and the value', async () => {
    const team = await createRecordTeam(database.db, 'convert-unmapped')
    const one = freshKey('mapped')
    const unmapped = `nobody_${randomUUID().replaceAll('-', '')}`
    const { vendorId, pageId } = await legacyRecords(team, `old_${one}`, unmapped)

    try {
      const run = convertLegacyContractingEntities(database.db, { [`old_${one}`]: [one] })

      await expect(run).rejects.toThrow(UnmappedContractingEntityError)
      await expect(run).rejects.toThrow(new RegExp(`Record ${pageId} \\(page\\) holds the contracting entity "${unmapped}"`, 'u'))
      // The vendor, which the map does name, was not converted either.
      expect(await fieldsOf(vendorId)).toMatchObject({ fields: { contractingEntity: `old_${one}` }, revision: 1 })
    } finally {
      // Leave no record in the old form for the next run.
      await database.db.delete(record).where(inArray(record.id, [vendorId, pageId]))
    }
  })

  it('stops before writing anything when a mapped key has no entry, naming the record and the key', async () => {
    const team = await createRecordTeam(database.db, 'convert-missing')
    const one = freshKey('present')
    const absent = freshKey('absent')
    await addEntries([one])
    const { vendorId, pageId } = await legacyRecords(team, `old_${one}`, `both_${one}`)

    try {
      const run = convertLegacyContractingEntities(database.db, { [`old_${one}`]: [one], [`both_${one}`]: [one, absent] })

      await expect(run).rejects.toThrow(MissingContractingEntityError)
      await expect(run).rejects.toThrow(new RegExp(`Record ${pageId} \\(page\\) .*the key "${absent}", but no contracting entity has that key`, 'u'))
      // The vendor's key exists, but it was not converted either.
      expect(await fieldsOf(vendorId)).toMatchObject({ fields: { contractingEntity: `old_${one}` }, revision: 1 })
    } finally {
      await database.db.delete(record).where(inArray(record.id, [vendorId, pageId]))
    }
  })
})
