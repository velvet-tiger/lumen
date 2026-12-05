import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { recordColumns } from './recordReads.ts'
import type { RecordRow } from './recordReads.ts'
import { record } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to the `record` table. Pass the transaction that also writes the
 * audit entry, so both commit or neither does.
 *
 * Every change after the first is optimistic: it names the revision it was
 * based on, and changes nothing when the record has moved on since. The
 * service then answers with the current version (plan §9.1).
 */

export type NewRecordRow = typeof record.$inferInsert

/** Inserts a record and gives back the row stored. A slug clash throws (`db/recordConstraints.ts`). */
export async function insertRecord(tx: DatabaseExecutor, values: NewRecordRow): Promise<RecordRow> {
  const [row] = await tx.insert(record).values(values).returning(recordColumns)

  if (row === undefined) {
    throw new Error(`Inserting record ${values.id} returned no row`)
  }

  return row
}

/** Whether a change needs the record to be active or archived. */
export type RecordState = 'active' | 'archived'

type ChangeableColumn = 'title' | 'slug' | 'status' | 'ownerId' | 'body' | 'fields' | 'classification' | 'reviewBy' | 'archivedAt'

/** What a change may set. A column left out, or undefined, keeps its value. The revision always goes up by one. */
export type RecordChanges = { readonly [Column in ChangeableColumn]?: NewRecordRow[Column] | undefined } & { readonly updatedAt: Date }

export interface RevisionTarget {
  readonly workspaceId: string
  readonly recordId: string
  /** The revision the change was based on. */
  readonly revision: number
  readonly state: RecordState
}

/**
 * Applies `changes` to the record when it is still at `target.revision` and
 * in `target.state`, and gives back the new row. Null, changing nothing,
 * when it is not: someone else changed it first, or it is gone. A slug clash
 * throws.
 */
export async function updateRecordAtRevision(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
  target: RevisionTarget,
  changes: RecordChanges,
): Promise<RecordRow | null> {
  const [row] = await tx
    .update(record)
    .set({ ...changes, revision: sql`${record.revision} + 1` })
    .where(
      and(
        withinScope(scope, record, target.workspaceId),
        eq(record.id, target.recordId),
        eq(record.revision, target.revision),
        target.state === 'active' ? isNull(record.archivedAt) : isNotNull(record.archivedAt),
      ),
    )
    .returning(recordColumns)

  return row ?? null
}

/**
 * Locks the record for update until the transaction ends. For a platform
 * admin's hard delete only, so it has no workspace scope (ADR-0005). Every
 * link write locks both its ends for share, and a link insert takes a key
 * share lock on both, so each one waits for this lock, and one that started
 * first has committed before it is granted.
 */
export async function lockRecordForUpdateForPlatformAdmin(tx: DatabaseExecutor, recordId: string): Promise<void> {
  await tx.select({ id: record.id }).from(record).where(eq(record.id, recordId)).for('update')
}

/**
 * Deletes the record when it is archived and still at `revision`, and gives
 * back the row deleted. Null, deleting nothing, when it is not. For a
 * platform admin's hard delete only, so it has no workspace scope
 * (ADR-0005). The owner foreign key refuses it while another record names
 * this one as its owner.
 */
export async function deleteArchivedRecordAtRevision(tx: DatabaseExecutor, recordId: string, revision: number): Promise<RecordRow | null> {
  const [row] = await tx
    .delete(record)
    .where(and(eq(record.id, recordId), eq(record.revision, revision), isNotNull(record.archivedAt)))
    .returning(recordColumns)

  return row ?? null
}
