import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, recordTag, tag } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of tags and of the tags on records (plan §5.2, ADR-0009). Every read
 * takes its workspace condition from `withinScope`, so a tag in a workspace
 * the caller cannot reach is never read. Changes nothing.
 */

export type TagRow = typeof tag.$inferSelect

/** A tag, with how many records carry it. */
export interface TagWithUseRow {
  readonly tag: TagRow
  /**
   * The records carrying it that the caller may see. Archived records count
   * too: their tags stay. A draft a viewer cannot see does not (ADR-0011).
   */
  readonly records: number
}

/** The tag's uses on records the caller may see, joined so the scope's record rules apply. */
function visibleUses(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string) {
  return db
    .select({ tagId: recordTag.tagId, records: count().as('records') })
    .from(recordTag)
    .innerJoin(record, and(eq(record.id, recordTag.recordId), eq(record.workspaceId, recordTag.workspaceId)))
    .where(and(withinScope(scope, recordTag, workspaceId), withinScope(scope, record, workspaceId)))
    .groupBy(recordTag.tagId)
}

/** A workspace's tags by name, ignoring case, with how many records carry each. Archived ones only when asked. */
export async function listTags(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, includeArchived: boolean): Promise<readonly TagWithUseRow[]> {
  const uses = visibleUses(db, scope, workspaceId).as('uses')

  const rows = await db
    .select({ tag, records: sql<number>`coalesce(${uses.records}, 0)::int` })
    .from(tag)
    .leftJoin(uses, eq(uses.tagId, tag.id))
    .where(and(withinScope(scope, tag, workspaceId), includeArchived ? undefined : isNull(tag.archivedAt)))
    .orderBy(sql`lower(${tag.name})`, asc(tag.id))

  return rows
}

/** The tag with this id in this workspace, if the caller's scope reaches it. */
export async function findTag(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, tagId: string): Promise<TagRow | null> {
  const [row] = await db
    .select()
    .from(tag)
    .where(and(withinScope(scope, tag, workspaceId), eq(tag.id, tagId)))
    .limit(1)

  return row ?? null
}

/**
 * The tag with this name in this workspace, ignoring case, archived or not,
 * if the caller's scope reaches it. `name` must already be normalised as
 * names are stored (`normaliseName`). Names are unique ignoring case, so
 * there is at most one.
 */
export async function findTagByName(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, name: string): Promise<TagRow | null> {
  const [row] = await db
    .select()
    .from(tag)
    .where(and(withinScope(scope, tag, workspaceId), sql`lower(${tag.name}) = lower(${name})`))
    .limit(1)

  return row ?? null
}

/** How many tags the workspace has, archived ones included. */
export async function countWorkspaceTags(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string): Promise<number> {
  const [row] = await db.select({ tags: count() }).from(tag).where(withinScope(scope, tag, workspaceId))

  return row?.tags ?? 0
}

/** How many records the caller may see carry the tag, as the tag list counts them. */
export async function countVisibleTagUses(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, tagId: string): Promise<number> {
  const [row] = await visibleUses(db, scope, workspaceId).having(eq(recordTag.tagId, tagId))

  return row?.records ?? 0
}

/**
 * How many records carry the tag, in its workspace, drafts included whoever
 * asks. For the check before a delete, which must never leave a record with
 * a tag that is gone. Only editors and owners delete, and they see every
 * record anyway.
 */
export async function countTagUses(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, tagId: string): Promise<number> {
  const [row] = await db
    .select({ records: count() })
    .from(recordTag)
    .where(and(withinScope(scope, recordTag, workspaceId), eq(recordTag.tagId, tagId)))

  return row?.records ?? 0
}

/** One tag on one record. */
export interface RecordTagRow {
  readonly recordId: string
  readonly id: string
  readonly name: string
  readonly archivedAt: Date | null
}

/** The tags on these records, by name ignoring case. A record outside the scope gives none. */
export async function listTagsOnRecords(db: DatabaseExecutor, scope: WorkspaceScope, recordIds: readonly string[]): Promise<readonly RecordTagRow[]> {
  if (recordIds.length === 0) {
    return []
  }

  return db
    .select({ recordId: recordTag.recordId, id: tag.id, name: tag.name, archivedAt: tag.archivedAt })
    .from(recordTag)
    .innerJoin(tag, and(eq(tag.id, recordTag.tagId), eq(tag.workspaceId, recordTag.workspaceId)))
    .where(and(withinScope(scope, recordTag), inArray(recordTag.recordId, [...recordIds])))
    .orderBy(sql`lower(${tag.name})`, asc(tag.id))
}
