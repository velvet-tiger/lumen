import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { recordTag, tag } from './schema/index.ts'
import type { TagRow } from './tagReads.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to the `tag` and `record_tag` tables. Pass the transaction that
 * also writes the audit entry, so both commit or neither does.
 */

export type NewTagRow = typeof tag.$inferInsert

/**
 * Holds a transaction-level advisory lock on creating tags in one workspace,
 * until the transaction ends. Two creates in a workspace then count its tags
 * one after the other, so neither can pass the cap on a stale count. A lock
 * of its own, so it never waits on writes to the workspace row.
 */
export async function lockTagCreation(tx: DatabaseExecutor, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`lumen:tag-create:${workspaceId}`}, 0))`)
}

/** Inserts a tag and gives back the row stored. A name clash throws (`db/tagConstraints.ts`). */
export async function insertTag(tx: DatabaseExecutor, values: NewTagRow): Promise<TagRow> {
  const [row] = await tx.insert(tag).values(values).returning()

  if (row === undefined) {
    throw new Error(`Inserting tag ${values.id} returned no row`)
  }

  return row
}

export interface TagTarget {
  readonly workspaceId: string
  readonly tagId: string
}

/** Renames the tag, and gives back the new row. Null, changing nothing, when the scope does not reach it. A name clash throws. */
export async function renameTag(tx: DatabaseExecutor, scope: WorkspaceScope, target: TagTarget, name: string, now: Date): Promise<TagRow | null> {
  const [row] = await tx
    .update(tag)
    .set({ name, updatedAt: now })
    .where(and(withinScope(scope, tag, target.workspaceId), eq(tag.id, target.tagId)))
    .returning()

  return row ?? null
}

/**
 * Archives the tag (`archivedAt` a time) or restores it (null), when it is
 * in the other state. Null, changing nothing, when it is not, or the scope
 * does not reach it.
 */
export async function setTagArchived(tx: DatabaseExecutor, scope: WorkspaceScope, target: TagTarget, archivedAt: Date | null, now: Date): Promise<TagRow | null> {
  const [row] = await tx
    .update(tag)
    .set({ archivedAt, updatedAt: now })
    .where(
      and(withinScope(scope, tag, target.workspaceId), eq(tag.id, target.tagId), archivedAt === null ? isNotNull(tag.archivedAt) : isNull(tag.archivedAt)),
    )
    .returning()

  return row ?? null
}

/**
 * Locks the tag for update until the transaction ends. A record write that
 * adds it holds it for share, so a delete waits for that write, and sees
 * the record that now carries it. Null when the scope does not reach it.
 */
export async function lockTagForUpdate(tx: DatabaseExecutor, scope: WorkspaceScope, target: TagTarget): Promise<TagRow | null> {
  const [row] = await tx
    .select()
    .from(tag)
    .where(and(withinScope(scope, tag, target.workspaceId), eq(tag.id, target.tagId)))
    .for('update')

  return row ?? null
}

/** Deletes the tag and gives back the row deleted. Null when the scope does not reach it. A tag still on a record throws on its key. */
export async function deleteTag(tx: DatabaseExecutor, scope: WorkspaceScope, target: TagTarget): Promise<TagRow | null> {
  const [row] = await tx
    .delete(tag)
    .where(and(withinScope(scope, tag, target.workspaceId), eq(tag.id, target.tagId)))
    .returning()

  return row ?? null
}

/** A tag a record write is about to set, as it is now. */
export interface LockedTag {
  readonly id: string
  readonly archivedAt: Date | null
}

/**
 * Locks these tags of one workspace for share until the transaction ends,
 * and reads whether each is archived. An archive, a rename or a delete of
 * one then waits for the record write, and one that committed first is
 * seen. A tag the scope does not reach, or in another workspace, is left out.
 */
export async function lockTagsForShare(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, tagIds: readonly string[]): Promise<readonly LockedTag[]> {
  if (tagIds.length === 0) {
    return []
  }

  return tx
    .select({ id: tag.id, archivedAt: tag.archivedAt })
    .from(tag)
    .where(and(withinScope(scope, tag, workspaceId), inArray(tag.id, [...tagIds])))
    .for('share')
}

export interface RecordTagsTarget {
  readonly workspaceId: string
  readonly recordId: string
}

/**
 * Makes the record carry exactly `tagIds`: removes the others and adds the
 * missing ones. Safe to repeat. Both keys hold: a tag from another
 * workspace, or one gone, throws.
 */
export async function replaceRecordTags(tx: DatabaseExecutor, scope: WorkspaceScope, target: RecordTagsTarget, tagIds: readonly string[]): Promise<void> {
  const onRecord = and(withinScope(scope, recordTag, target.workspaceId), eq(recordTag.recordId, target.recordId))

  await tx.delete(recordTag).where(tagIds.length === 0 ? onRecord : and(onRecord, notInArray(recordTag.tagId, [...tagIds])))

  if (tagIds.length > 0) {
    await tx
      .insert(recordTag)
      .values(tagIds.map((tagId) => ({ recordId: target.recordId, tagId, workspaceId: target.workspaceId })))
      .onConflictDoNothing()
  }
}
