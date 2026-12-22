import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'

import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import type { DatabaseExecutor } from './connection.ts'
import { pageTree, record, recordTag } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the handbook tree (ADR-0012). Every read joins the Page's
 * `record` row and takes its workspace condition from the scope module on
 * both, so a draft a viewer cannot see never comes back (ADR-0011).
 * Changes nothing. `hasChildPagesForPlatformAdmin` is the one exception, and
 * says so in its name.
 */

/** One Page and where it sits, as the tree shows it. */
export interface PageTreeRow {
  readonly id: string
  readonly title: string
  readonly slug: string
  readonly status: string
  /** The Page's `kind` field, as stored, or null when it has none. */
  readonly kind: string | null
  readonly revision: number
  readonly archivedAt: Date | null
  readonly parentId: string | null
  readonly sortKey: string
}

export interface PageTreeQuery {
  /** Only Pages carrying this tag. */
  readonly tagId: string | null
  /** At most this many rows. */
  readonly limit: number
}

const kindSchema = z.string().nullable()

/** A tree row's own record. */
const onPageRecord = and(eq(record.id, pageTree.recordId), eq(record.workspaceId, pageTree.workspaceId))

/**
 * Every Page of the workspace the caller may see, archived ones too, with
 * where each sits. Siblings come in their order, so a parent's children keep
 * it whatever else is filtered out.
 */
export async function listPageTree(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, query: PageTreeQuery): Promise<readonly PageTreeRow[]> {
  const rows = await db
    .select({
      id: record.id,
      title: record.title,
      slug: record.slug,
      status: record.status,
      kind: sql<unknown>`${record.fields} ->> 'kind'`,
      revision: record.revision,
      archivedAt: record.archivedAt,
      parentId: pageTree.parentId,
      sortKey: pageTree.sortKey,
    })
    .from(pageTree)
    .innerJoin(record, onPageRecord)
    .where(
      and(
        withinScope(scope, pageTree, workspaceId),
        withinScope(scope, record, workspaceId),
        eq(record.type, PAGE_RECORD_TYPE),
        query.tagId === null
          ? undefined
          : sql`exists (select 1 from ${recordTag} where ${recordTag.recordId} = ${record.id} and ${recordTag.workspaceId} = ${record.workspaceId} and ${recordTag.tagId} = ${query.tagId})`,
      ),
    )
    .orderBy(sql`${pageTree.sortKey} collate "C"`, asc(record.id))
    .limit(query.limit)

  // `->>` gives text or null, so anything else is a broken query: fail loudly.
  return rows.map((row) => ({ ...row, kind: kindSchema.parse(row.kind) }))
}

/** Where a Page sits. */
export interface PagePlacementRow {
  readonly parentId: string | null
  readonly sortKey: string
}

/** Where the Page sits, or null when the scope does not reach it or it has no row. */
export async function findPagePlacement(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, pageId: string): Promise<PagePlacementRow | null> {
  const [row] = await db
    .select({ parentId: pageTree.parentId, sortKey: pageTree.sortKey })
    .from(pageTree)
    .innerJoin(record, onPageRecord)
    .where(and(withinScope(scope, pageTree, workspaceId), withinScope(scope, record, workspaceId), eq(pageTree.recordId, pageId)))
    .limit(1)

  return row ?? null
}

/** A sibling's id and key. */
export interface PageSiblingRow {
  readonly id: string
  readonly sortKey: string
}

/**
 * The Pages directly under `parentId` (null: at the top), archived ones too,
 * in their order. For working out a new key, under the tree lock.
 */
export async function listPageSiblings(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, parentId: string | null): Promise<readonly PageSiblingRow[]> {
  return db
    .select({ id: pageTree.recordId, sortKey: pageTree.sortKey })
    .from(pageTree)
    .innerJoin(record, onPageRecord)
    .where(
      and(
        withinScope(scope, pageTree, workspaceId),
        withinScope(scope, record, workspaceId),
        parentId === null ? isNull(pageTree.parentId) : eq(pageTree.parentId, parentId),
      ),
    )
    .orderBy(sql`${pageTree.sortKey} collate "C"`, asc(pageTree.recordId))
}

const ancestorSchema = z.object({ id: z.string() })

/**
 * The ids of `pageId` and every Page above it, nearest first. Under the tree
 * lock, for refusing a move that would make a loop. A loop already stored
 * would repeat forever, so the walk stops at the workspace's Page count.
 */
export async function listPageAncestry(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, pageId: string): Promise<readonly string[]> {
  const rows = await db.execute(sql`
    with recursive ancestry(id, parent_id, depth) as (
      select ${pageTree.recordId}, ${pageTree.parentId}, 0
      from ${pageTree}
      join ${record} on ${onPageRecord}
      where ${withinScope(scope, pageTree, workspaceId)} and ${withinScope(scope, record, workspaceId)} and ${pageTree.recordId} = ${pageId}
      union all
      select ${pageTree.recordId}, ${pageTree.parentId}, ancestry.depth + 1
      from ${pageTree}
      join ${record} on ${onPageRecord}
      join ancestry on ${pageTree.recordId} = ancestry.parent_id
      where ${withinScope(scope, pageTree, workspaceId)} and ${withinScope(scope, record, workspaceId)}
        and ancestry.depth < (select count(*) from ${pageTree} where ${withinScope(scope, pageTree, workspaceId)})
    )
    select id from ancestry order by depth
  `)

  return rows.map((row) => ancestorSchema.parse(row).id)
}

/**
 * True when any Page sits under this one, in any workspace. For a platform
 * admin's hard delete only, which needs no membership (ADR-0005), so it has
 * no scope. Gives back no content.
 */
export async function hasChildPagesForPlatformAdmin(db: DatabaseExecutor, pageId: string): Promise<boolean> {
  const rows = await db.select({ id: pageTree.recordId }).from(pageTree).where(eq(pageTree.parentId, pageId)).limit(1)

  return rows.length > 0
}
