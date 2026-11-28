import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'

import type { Database, DatabaseExecutor } from './connection.ts'
import { record } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the `record` table. Every read a caller's request makes takes its
 * workspace condition from the scope module, so none can return a record
 * outside the caller's reach. The two exceptions say so in their names:
 * `findRecordForPlatformAdmin`, `findOwnerCandidate` and `ownsOtherRecords`.
 *
 * Rows come back as stored. The service checks `type`, `status` and `fields`
 * against the type registry.
 */

export type RecordRow = typeof record.$inferSelect

/** The orders a page of records can come in. Each breaks ties on the id. */
export const RECORD_SORTS = ['updated', 'title', 'review_by'] as const

/**
 * - `updated`: most recently updated first.
 * - `title`: by title, A to Z, in the database's collation.
 * - `review_by`: soonest review date first, records with none last.
 */
export type RecordSort = (typeof RECORD_SORTS)[number]

/**
 * Where a page starts: the record just after this one, in the page's order.
 * Holds the sort value of the last record on the previous page, so a record
 * that changes between pages neither restarts the list nor repeats it.
 *
 * `updatedAt` is the database's own text for `updated_at`, to the
 * microsecond, because a JavaScript Date keeps only milliseconds and would
 * skip or repeat records.
 */
export type RecordPosition =
  | { readonly sort: 'updated'; readonly updatedAt: string; readonly id: string }
  | { readonly sort: 'title'; readonly title: string; readonly id: string }
  | { readonly sort: 'review_by'; readonly reviewBy: string | null; readonly id: string }

/** `updated_at` in UTC to the microsecond, in a form `::timestamptz` reads back exactly. */
export const RECORD_POSITION_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u

export interface ListedRecordRow {
  readonly row: RecordRow
  readonly position: RecordPosition
}

/** A typed field that must equal a value. `key` is a top-level field of the type, checked by the caller. */
export interface RecordFieldEquals {
  readonly key: string
  /** Compared with the field as text, as `fields ->> key` gives it. */
  readonly value: string
}

export interface RecordPageQuery {
  /** Only records of this type, or every type when null. */
  readonly type: string | null
  readonly status: string | null
  readonly ownerId: string | null
  readonly fieldEquals: readonly RecordFieldEquals[]
  readonly includeArchived: boolean
  readonly sort: RecordSort
  /** Must have the same sort as the query. */
  readonly after: RecordPosition | null
  readonly limit: number
}

/** The record with this id in this workspace, if the caller's scope reaches it. Changes nothing. */
export async function findRecord(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  workspaceId: string,
  recordId: string,
): Promise<RecordRow | null> {
  const [row] = await db
    .select()
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.id, recordId)))
    .limit(1)

  return row ?? null
}

/** The condition for "after this position", in the order of the position's sort. */
function afterPosition(after: RecordPosition): SQL {
  switch (after.sort) {
    case 'updated':
      return sql`(${record.updatedAt}, ${record.id}) < (${after.updatedAt}::timestamptz, ${after.id})`
    case 'title':
      return sql`(${record.title}, ${record.id}) > (${after.title}, ${after.id})`
    case 'review_by':
      // Nulls come last, so after a dated record come later dates, then every undated one.
      return after.reviewBy === null
        ? sql`(${record.reviewBy} is null and ${record.id} > ${after.id})`
        : sql`(${record.reviewBy} > ${after.reviewBy}::date or (${record.reviewBy} = ${after.reviewBy}::date and ${record.id} > ${after.id}) or ${record.reviewBy} is null)`
  }
}

function orderFor(sort: RecordSort): readonly SQL[] {
  switch (sort) {
    case 'updated':
      return [desc(record.updatedAt), desc(record.id)]
    case 'title':
      return [asc(record.title), asc(record.id)]
    case 'review_by':
      return [sql`${record.reviewBy} asc nulls last`, asc(record.id)]
  }
}

function pageConditions(scope: WorkspaceScope, workspaceId: string, query: RecordPageQuery): SQL | undefined {
  const parts: SQL[] = [withinScope(scope, record, workspaceId)]

  if (query.type !== null) {
    parts.push(eq(record.type, query.type))
  }

  if (query.status !== null) {
    parts.push(eq(record.status, query.status))
  }

  if (query.ownerId !== null) {
    parts.push(eq(record.ownerId, query.ownerId))
  }

  for (const field of query.fieldEquals) {
    // Both are parameters: the key is never spliced into the SQL.
    parts.push(sql`${record.fields} ->> ${field.key} = ${field.value}`)
  }

  if (!query.includeArchived) {
    parts.push(isNull(record.archivedAt))
  }

  if (query.after !== null) {
    parts.push(afterPosition(query.after))
  }

  return and(...parts)
}

const positionTimeSchema = z.string().regex(RECORD_POSITION_TIME_PATTERN)

function positionOf(sort: RecordSort, row: RecordRow, positionTime: string): RecordPosition {
  switch (sort) {
    case 'updated':
      // to_char always gives this form, so a parse failure is a bug: fail loudly.
      return { sort, updatedAt: positionTimeSchema.parse(positionTime), id: row.id }
    case 'title':
      return { sort, title: row.title, id: row.id }
    case 'review_by':
      return { sort, reviewBy: row.reviewBy, id: row.id }
  }
}

/** One page of a workspace's records, in the query's order. Changes nothing. */
export async function listRecords(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  query: RecordPageQuery,
): Promise<readonly ListedRecordRow[]> {
  if (query.after !== null && query.after.sort !== query.sort) {
    throw new Error(`listRecords: a ${query.after.sort} position cannot start a page sorted by ${query.sort}`)
  }

  const rows = await db
    .select({
      row: record,
      positionTime: sql<string>`to_char(${record.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(record)
    .where(pageConditions(scope, workspaceId, query))
    .orderBy(...orderFor(query.sort))
    .limit(query.limit)

  return rows.map(({ row, positionTime }) => ({ row, position: positionOf(query.sort, row, positionTime) }))
}

/** A Person record as an owner picker shows it: no fields, no body. */
export interface PersonSummaryRow {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
}

/**
 * The current (unarchived) records of type `person` in every workspace the
 * caller's scope reaches, by title. For choosing an owner. Changes nothing.
 */
export async function listReachablePersons(
  db: Database,
  scope: WorkspaceScope,
  personType: string,
  limit: number,
): Promise<readonly PersonSummaryRow[]> {
  return db
    .select({ id: record.id, workspaceId: record.workspaceId, title: record.title })
    .from(record)
    .where(and(withinScope(scope, record), eq(record.type, personType), isNull(record.archivedAt)))
    .orderBy(asc(record.title), asc(record.id))
    .limit(limit)
}

/**
 * Any record, whoever is asking. For a platform admin's hard delete only:
 * the caller checks the admin first, and shows the admin no content
 * (ADR-0005). Changes nothing.
 */
export async function findRecordForPlatformAdmin(db: DatabaseExecutor, recordId: string): Promise<RecordRow | null> {
  const [row] = await db.select().from(record).where(eq(record.id, recordId)).limit(1)

  return row ?? null
}

/** What an owner check needs to know about a would-be owner. */
export interface OwnerCandidate {
  readonly type: string
  readonly archivedAt: Date | null
}

/**
 * The type and archive state of the record with this id, in any workspace,
 * or null when there is none. For checking a new owner is a current
 * Person: owners live in the Company workspace, which the caller may not be
 * a member of. Gives back no content. Changes nothing.
 *
 * TODO(LIT-22): owners become links, and links check "may this caller see
 * that a record exists in workspace X" in the scope module. Move this check
 * there then.
 */
export async function findOwnerCandidate(db: DatabaseExecutor, ownerId: string): Promise<OwnerCandidate | null> {
  const [row] = await db.select({ type: record.type, archivedAt: record.archivedAt }).from(record).where(eq(record.id, ownerId)).limit(1)

  return row ?? null
}

/**
 * True when any other record, in any workspace, names this one as its
 * owner. For a hard delete, which the owner foreign key would refuse. A
 * record naming itself does not count: deleting it removes both ends.
 * Changes nothing.
 */
export async function ownsOtherRecords(db: DatabaseExecutor, recordId: string): Promise<boolean> {
  const rows = await db
    .select({ id: record.id })
    .from(record)
    .where(and(eq(record.ownerId, recordId), ne(record.id, recordId)))
    .limit(1)

  return rows.length > 0
}
