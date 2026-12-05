import { and, asc, desc, eq, getTableColumns, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'

import { fieldSortKey, isFieldRecordSort } from '../records/recordSorts.ts'
import type { FieldRecordSort, RecordSort } from '../records/recordSorts.ts'
import type { Database, DatabaseExecutor } from './connection.ts'
import { record, recordTag, workspace } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the `record` table. Every read a caller's request makes takes its
 * workspace condition from the scope module, so none can return a record
 * outside the caller's reach. The exceptions say so in their names:
 * `findRecordForPlatformAdmin`, `findOwnerCandidate` and `ownsOtherRecords`.
 *
 * Rows come back as stored. The service checks `type`, `status` and `fields`
 * against the type registry.
 */

/**
 * A stored record, as every read but search gives it back: without the
 * generated `search_vector` (ADR-0022), which only the search index reads.
 */
export type RecordRow = Omit<typeof record.$inferSelect, 'searchVector'>

function withoutSearchVector<Columns extends { readonly searchVector: unknown }>(columns: Columns): Omit<Columns, 'searchVector'> {
  const { searchVector: _searchVector, ...rest } = columns

  return rest
}

/** Every column of `record` but `search_vector`. Select and return these, never the whole table. */
export const recordColumns = withoutSearchVector(getTableColumns(record))

// The built-in sorts, and the type of every sort, field sorts included (`records/recordSorts.ts`).
export { RECORD_SORTS } from '../records/recordSorts.ts'
export type { RecordSort } from '../records/recordSorts.ts'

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
  /** `value` is the field's date as stored, `YYYY-MM-DD`, or null when the record has none. */
  | FieldPosition

export interface FieldPosition {
  readonly sort: FieldRecordSort
  readonly value: string | null
  readonly id: string
}

/** True for a position in a `field:<key>` sort. */
export function isFieldPosition(position: RecordPosition): position is FieldPosition {
  return isFieldRecordSort(position.sort)
}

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
  /** Only records whose title holds this text, ignoring case, or every title when null. Matched literally: no wildcards. */
  readonly titleContains: string | null
  readonly status: string | null
  /** Statuses to leave out, such as a type's hidden ones. Empty: none. */
  readonly excludedStatuses: readonly string[]
  readonly ownerId: string | null
  /** Only records carrying this tag. */
  readonly tagId: string | null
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
    .select(recordColumns)
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.id, recordId)))
    .limit(1)

  return row ?? null
}

/** The record with this id in any workspace the caller's scope reaches, or null. For a link's target, which may be in another workspace. Changes nothing. */
export async function findRecordInScope(db: DatabaseExecutor, scope: WorkspaceScope, recordId: string): Promise<RecordRow | null> {
  const [row] = await db
    .select(recordColumns)
    .from(record)
    .where(and(withinScope(scope, record), eq(record.id, recordId)))
    .limit(1)

  return row ?? null
}

/** What a link shows of a record the caller can see. */
export interface RecordSummaryRow {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly status: string
  readonly archivedAt: Date | null
  readonly workspaceId: string
}

/** The records with these ids that the caller's scope reaches. Any other id is left out. Changes nothing. */
export async function listRecordSummaries(db: DatabaseExecutor, scope: WorkspaceScope, recordIds: readonly string[]): Promise<readonly RecordSummaryRow[]> {
  if (recordIds.length === 0) {
    return []
  }

  return db
    .select({ id: record.id, type: record.type, title: record.title, status: record.status, archivedAt: record.archivedAt, workspaceId: record.workspaceId })
    .from(record)
    .where(and(withinScope(scope, record), inArray(record.id, [...recordIds])))
}

/** A record a caller may choose as a link's target. */
export interface LinkTargetRow {
  readonly id: string
  readonly title: string
  readonly workspaceId: string
  readonly workspaceSlug: string
  readonly workspaceName: string
}

/**
 * Current records of one type in every workspace the scope reaches, by
 * workspace name, then title. At most `limit` rows. Changes nothing.
 */
export async function listLinkTargets(db: DatabaseExecutor, scope: WorkspaceScope, type: string, limit: number): Promise<readonly LinkTargetRow[]> {
  return db
    .select({ id: record.id, title: record.title, workspaceId: workspace.id, workspaceSlug: workspace.slug, workspaceName: workspace.name })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(withinScope(scope, record), eq(record.type, type), isNull(record.archivedAt)))
    .orderBy(asc(workspace.name), asc(record.title), asc(record.id))
    .limit(limit)
}

/** The field a field sort names. Throws for any other sort: the caller has checked it is one. */
function sortedField(sort: RecordSort): string {
  const key = fieldSortKey(sort)

  if (key === null) {
    throw new Error(`recordReads: "${sort}" is not a field sort`)
  }

  return key
}

/**
 * A field's text, compared byte by byte. Dates are `YYYY-MM-DD`, so that
 * orders them as dates whatever the database's collation, which may give
 * punctuation less weight. The key is a parameter, never spliced into the SQL.
 */
function fieldText(key: string): SQL {
  return sql`((${record.fields} ->> ${key}) collate "C")`
}

/** "After this position" in a field sort: later dates, then every record with none, as `review_by` does. */
function afterFieldPosition(after: FieldPosition): SQL {
  const value = fieldText(sortedField(after.sort))

  return after.value === null
    ? sql`(${value} is null and ${record.id} > ${after.id})`
    : sql`(${value} > (${after.value} collate "C") or (${value} = (${after.value} collate "C") and ${record.id} > ${after.id}) or ${value} is null)`
}

/** The condition for "after this position", in the order of the position's sort. */
function afterPosition(after: RecordPosition): SQL {
  if (isFieldPosition(after)) {
    return afterFieldPosition(after)
  }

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
  if (isFieldRecordSort(sort)) {
    return [sql`${fieldText(sortedField(sort))} asc nulls last`, asc(record.id)]
  }

  switch (sort) {
    case 'updated':
      return [desc(record.updatedAt), desc(record.id)]
    case 'title':
      return [asc(record.title), asc(record.id)]
    case 'review_by':
      return [sql`${record.reviewBy} asc nulls last`, asc(record.id)]
  }
}

const LIKE_ESCAPE = '\\'

/** A LIKE pattern that matches `text` anywhere, with `%`, `_` and the escape character matching themselves. Pure. */
function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/gu, (character) => `${LIKE_ESCAPE}${character}`)}%`
}

function pageConditions(scope: WorkspaceScope, workspaceId: string, query: RecordPageQuery): SQL | undefined {
  const parts: SQL[] = [withinScope(scope, record, workspaceId)]

  if (query.type !== null) {
    parts.push(eq(record.type, query.type))
  }

  if (query.titleContains !== null) {
    // A parameter, with the pattern's own characters escaped, so the caller's text never acts as a wildcard.
    parts.push(sql`${record.title} ilike ${containsPattern(query.titleContains)} escape ${LIKE_ESCAPE}`)
  }

  if (query.status !== null) {
    parts.push(eq(record.status, query.status))
  }

  if (query.excludedStatuses.length > 0) {
    parts.push(notInArray(record.status, [...query.excludedStatuses]))
  }

  if (query.ownerId !== null) {
    parts.push(eq(record.ownerId, query.ownerId))
  }

  if (query.tagId !== null) {
    // A record's tags are in its own workspace, so the record's scope covers them.
    parts.push(
      sql`exists (select 1 from ${recordTag} where ${recordTag.recordId} = ${record.id} and ${recordTag.workspaceId} = ${record.workspaceId} and ${recordTag.tagId} = ${query.tagId})`,
    )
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

const storedFieldsSchema = z.record(z.string(), z.unknown())

/** A field's stored text, as `->>` gives it. Only date fields are sortable, so it is a string or absent. */
function storedText(row: RecordRow, key: string): string | null {
  const fields = storedFieldsSchema.parse(row.fields)
  const value = Object.hasOwn(fields, key) ? fields[key] : undefined

  if (value === undefined || value === null) {
    return null
  }

  if (typeof value !== 'string') {
    throw new Error(`recordReads: record ${row.id} holds a sorted field "${key}" that is not text`)
  }

  return value
}

function positionOf(sort: RecordSort, row: RecordRow, positionTime: string): RecordPosition {
  if (isFieldRecordSort(sort)) {
    return { sort, value: storedText(row, sortedField(sort)), id: row.id }
  }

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
      row: recordColumns,
      positionTime: sql<string>`to_char(${record.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(record)
    .where(pageConditions(scope, workspaceId, query))
    .orderBy(...orderFor(query.sort))
    .limit(query.limit)

  return rows.map(({ row, positionTime }) => ({ row, position: positionOf(query.sort, row, positionTime) }))
}

/**
 * Any record, whoever is asking. For a platform admin's hard delete only:
 * the caller checks the admin first, and shows the admin no content
 * (ADR-0005). Changes nothing.
 */
export async function findRecordForPlatformAdmin(db: DatabaseExecutor, recordId: string): Promise<RecordRow | null> {
  const [row] = await db.select(recordColumns).from(record).where(eq(record.id, recordId)).limit(1)

  return row ?? null
}

/** What an owner check needs to know about a would-be owner. */
export interface OwnerCandidate {
  readonly type: string
  readonly archivedAt: Date | null
  readonly workspaceSlug: string
}

/**
 * The type, archive state and workspace of the record with this id, in any
 * workspace, or null when there is none. For checking a new owner is a
 * current Person in the directory workspace: that workspace may be one the
 * caller is not a member of. Gives back no content. Changes nothing.
 *
 * Owners stay stored here and show as derived links (ADR-0008). Reading
 * them as links goes through the scope module's link-end exception
 * (`db/linkReads.ts`); this check needs the would-be owner's type and
 * workspace before any link exists, so it stays its own named exception.
 */
export async function findOwnerCandidate(db: DatabaseExecutor, ownerId: string): Promise<OwnerCandidate | null> {
  const [row] = await db
    .select({ type: record.type, archivedAt: record.archivedAt, workspaceSlug: workspace.slug })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(eq(record.id, ownerId))
    .limit(1)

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
