import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm'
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

/**
 * Where a page starts: the record just after this one, most recently
 * updated first. The time is the database's own text for `updated_at`, to
 * the microsecond, because a JavaScript Date keeps only milliseconds and
 * would skip or repeat records.
 */
export interface RecordPosition {
  readonly updatedAt: string
  readonly id: string
}

/** `updated_at` in UTC to the microsecond, in a form `::timestamptz` reads back exactly. */
export const RECORD_POSITION_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u

export interface ListedRecordRow {
  readonly row: RecordRow
  readonly position: RecordPosition
}

export interface RecordPageQuery {
  /** Only records of this type, or every type when null. */
  readonly type: string | null
  readonly includeArchived: boolean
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

function pageConditions(scope: WorkspaceScope, workspaceId: string, query: RecordPageQuery): SQL | undefined {
  const parts: SQL[] = [withinScope(scope, record, workspaceId)]

  if (query.type !== null) {
    parts.push(eq(record.type, query.type))
  }

  if (!query.includeArchived) {
    parts.push(isNull(record.archivedAt))
  }

  if (query.after !== null) {
    parts.push(sql`(${record.updatedAt}, ${record.id}) < (${query.after.updatedAt}::timestamptz, ${query.after.id})`)
  }

  return and(...parts)
}

const positionTimeSchema = z.string().regex(RECORD_POSITION_TIME_PATTERN)

/** One page of a workspace's records, most recently updated first. Changes nothing. */
export async function listRecords(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  query: RecordPageQuery,
): Promise<readonly ListedRecordRow[]> {
  const rows = await db
    .select({
      row: record,
      positionTime: sql<string>`to_char(${record.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(record)
    .where(pageConditions(scope, workspaceId, query))
    .orderBy(desc(record.updatedAt), desc(record.id))
    .limit(query.limit)

  // to_char always gives this form, so a parse failure is a bug: fail loudly.
  return rows.map(({ row, positionTime }) => ({ row, position: { updatedAt: positionTimeSchema.parse(positionTime), id: row.id } }))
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
