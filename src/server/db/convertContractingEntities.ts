import { and, asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'

import { serverInstance } from '../../instance/server/settings.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import { VENDOR_CONTRACTING_ENTITIES_FIELD, VENDOR_TYPE } from '../records/vendorType.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database, DatabaseExecutor } from './connection.ts'
import { findContractingEntitiesByKey } from './contractingEntityReads.ts'
import { recordColumns } from './recordReads.ts'
import type { RecordRow } from './recordReads.ts'
import { externalRefsForRevision } from './externalRefReads.ts'
import { insertRevision } from './revisionWrites.ts'
import type { RevisionTag } from './revisionWrites.ts'
import { record, recordTag, tag } from './schema/index.ts'

/**
 * Converts records written before contracting entities became data
 * (ADR-0025), for `make seed`. A Vendor held one value in
 * `contractingEntity`; it now holds a list of keys in `contractingEntities`.
 * A policy Page held one value in `appliesTo`; it now holds a list there.
 * The instance's legacy map says which keys each old value becomes, such as
 * `both` to two keys.
 *
 * Each record is rewritten in its own transaction, through the revision
 * write path: a new revision with actor operator, surface cli and a change
 * summary, and a `record.updated` audit entry. Revisions already written are
 * never changed; the database refuses it. A record already converted is
 * skipped, so running it again changes nothing.
 *
 * Every old value is checked against the map, and every key it maps to
 * against the table, before any record is rewritten. A value missing from
 * the map, or a key with no entry, archived or not, stops the run with the
 * record id and the value or key named, and nothing is converted. A key with
 * no entry would stay valid on the record as "already held", and a later
 * entry made with that key would take it over.
 */

const VENDOR_RECORD_TYPE = VENDOR_TYPE.name
const LEGACY_VENDOR_FIELD = 'contractingEntity'
const PAGE_FIELD = 'appliesTo'

const CHANGE_SUMMARY = 'Converted the contracting entity to the managed list (ADR-0025).'

export type LegacyContractingEntities = Readonly<Record<string, readonly string[]>>

/** Thrown when a record holds an old value the legacy map does not name. Nothing has been converted. */
export class UnmappedContractingEntityError extends Error {
  override readonly name = 'UnmappedContractingEntityError'
}

/** Thrown when the legacy map turns a record's old value into a key the table has no entry for. Nothing has been converted. */
export class MissingContractingEntityError extends Error {
  override readonly name = 'MissingContractingEntityError'
}

export interface ContractingEntityConversionOutcome {
  /** The ids of the records this run rewrote. */
  readonly converted: readonly string[]
}

/** A record still in the old form: the field holds one text value. */
interface LegacyRecord {
  readonly id: string
  readonly type: string
  readonly value: string
}

/** The field a type's old value sits in, and the field its list goes to. */
function fieldsFor(type: string): { readonly from: string; readonly to: string } {
  return type === VENDOR_RECORD_TYPE ? { from: LEGACY_VENDOR_FIELD, to: VENDOR_CONTRACTING_ENTITIES_FIELD } : { from: PAGE_FIELD, to: PAGE_FIELD }
}

/** Every Vendor and Page, archived ones included, whose field still holds one text value. Reads only. */
async function findLegacyRecords(db: DatabaseExecutor): Promise<readonly LegacyRecord[]> {
  const rows = await db
    .select({
      id: record.id,
      type: record.type,
      value: sql<string>`case when ${record.type} = ${VENDOR_RECORD_TYPE} then ${record.fields} ->> ${LEGACY_VENDOR_FIELD} else ${record.fields} ->> ${PAGE_FIELD} end`,
    })
    .from(record)
    .where(
      sql`(${record.type} = ${VENDOR_RECORD_TYPE} and jsonb_typeof(${record.fields} -> ${LEGACY_VENDOR_FIELD}) = 'string')
        or (${record.type} = ${PAGE_RECORD_TYPE} and jsonb_typeof(${record.fields} -> ${PAGE_FIELD}) = 'string')`,
    )
    .orderBy(record.id)

  return rows
}

/** The keys an old value becomes. Throws for a value the map does not name. Pure. */
function keysFor(legacy: LegacyContractingEntities, found: LegacyRecord): readonly string[] {
  const keys = Object.hasOwn(legacy, found.value) ? legacy[found.value] : undefined

  if (keys === undefined) {
    throw new UnmappedContractingEntityError(
      `Record ${found.id} (${found.type}) holds the contracting entity "${found.value}", which legacyContractingEntities in src/instance/server/settings.ts does not name. Add it to the map, then run make seed again. Nothing was converted.`,
    )
  }

  return keys
}

/** A record's stored fields. The database keeps them a JSON object (`record_fields_check`). */
const storedFieldsSchema = z.record(z.string(), z.unknown())

type StoredFields = z.infer<typeof storedFieldsSchema>

/** The record's fields with the old value replaced by its list of keys. Pure. */
function convertedFields(fields: StoredFields, type: string, keys: readonly string[]): StoredFields {
  const { from, to } = fieldsFor(type)
  const converted: StoredFields = { ...fields }

  delete converted[from]
  converted[to] = [...keys]
  return converted
}

/** The tags the record carries, as its revision keeps them. */
async function tagsOf(tx: DatabaseExecutor, recordId: string): Promise<readonly RevisionTag[]> {
  // The record service's order, so comparing revisions shows no tag change.
  return tx
    .select({ id: tag.id, name: tag.name })
    .from(recordTag)
    .innerJoin(tag, eq(tag.id, recordTag.tagId))
    .where(eq(recordTag.recordId, recordId))
    .orderBy(asc(sql`lower(${tag.name})`), asc(tag.id))
}

/**
 * Rewrites one record, if it is still in the old form when locked. True
 * when it was rewritten. The revision and the audit entry commit with it.
 */
async function convertOne(db: Database, found: LegacyRecord, keys: readonly string[]): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [locked] = await tx.select(recordColumns).from(record).where(eq(record.id, found.id)).for('update')

    if (locked === undefined) {
      return false
    }

    const fields = storedFieldsSchema.parse(locked.fields)

    // Changed since the scan, by a person or another run: leave it.
    if (fields[fieldsFor(found.type).from] !== found.value) {
      return false
    }

    const [updated]: RecordRow[] = await tx
      .update(record)
      .set({ fields: convertedFields(fields, found.type, keys), revision: sql`${record.revision} + 1`, updatedAt: new Date() })
      .where(and(eq(record.id, locked.id), eq(record.revision, locked.revision)))
      .returning(recordColumns)

    if (updated === undefined) {
      throw new Error(`Converting record ${locked.id}: the update found no row at revision ${locked.revision}, though it was locked`)
    }

    await insertRevision(tx, updated, { tags: await tagsOf(tx, updated.id), externalRefs: await externalRefsForRevision(tx, updated.id) }, {
      actorKind: 'operator',
      actorAccountId: null,
      actorCredentialId: null,
      surface: 'cli',
      summary: CHANGE_SUMMARY,
      sources: [],
      revertedFrom: null,
    })
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'record.updated',
      actor: { kind: 'operator' },
      surface: 'cli',
      workspaceId: updated.workspaceId,
      targetId: updated.id,
      details: { type: updated.type, revision: updated.revision },
    })
    return true
  })
}

/** Throws `MissingContractingEntityError` for the first planned key with no entry, archived or not. Reads only. */
async function checkKeysExist(db: DatabaseExecutor, planned: readonly { readonly candidate: LegacyRecord; readonly keys: readonly string[] }[]): Promise<void> {
  const wanted = [...new Set(planned.flatMap(({ keys }) => keys))]

  if (wanted.length === 0) {
    return
  }

  const existing = new Set((await findContractingEntitiesByKey(db, wanted)).map((row) => row.key))

  for (const { candidate, keys } of planned) {
    const missing = keys.find((key) => !existing.has(key))

    if (missing !== undefined) {
      throw new MissingContractingEntityError(
        `Record ${candidate.id} (${candidate.type}) holds the contracting entity "${candidate.value}", which legacyContractingEntities maps to the key "${missing}", but no contracting entity has that key. Create it on /admin, or free its name so make seed can create the starter, then run make seed again. Nothing was converted.`,
      )
    }
  }
}

/** Converts every Vendor and Page still in the old form. Safe to repeat. Throws `UnmappedContractingEntityError` or `MissingContractingEntityError` before writing anything. */
export async function convertLegacyContractingEntities(
  db: Database,
  legacy: LegacyContractingEntities = serverInstance.legacyContractingEntities,
): Promise<ContractingEntityConversionOutcome> {
  const found = await findLegacyRecords(db)
  const planned = found.map((candidate) => ({ candidate, keys: keysFor(legacy, candidate) }))
  await checkKeysExist(db, planned)
  const converted: string[] = []

  for (const { candidate, keys } of planned) {
    if (await convertOne(db, candidate, keys)) {
      converted.push(candidate.id)
    }
  }

  return { converted }
}

/** What happened, for the person running the command. Ids only: a title can name a person. */
export function describeContractingEntityConversion(outcome: ContractingEntityConversionOutcome): string {
  return outcome.converted.length === 0
    ? 'No record holds an old contracting entity value. Nothing changed.'
    : `Converted the contracting entities of ${outcome.converted.length} records: ${outcome.converted.join(', ')}.`
}
