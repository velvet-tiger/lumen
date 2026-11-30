import { and, eq, sql } from 'drizzle-orm'

import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import type { DatabaseExecutor } from './connection.ts'
import { pageTree, record } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to the handbook tree (ADR-0012). Pass the transaction that also
 * writes the Page and the audit entry, so all commit or none does.
 */

/**
 * Holds the workspace's tree lock until the transaction ends. Every Page
 * create and every move takes it first, so two of them cannot both pass the
 * loop check, or both take the same key. A transaction-scoped advisory lock,
 * so nothing else in the workspace waits for it.
 */
export async function lockPageTree(tx: DatabaseExecutor, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`lumen.page_tree:${workspaceId}`}, 0))`)
}

/** What a move re-checks on the Page it holds locked. */
export interface LockedPageRow {
  readonly revision: number
  readonly archivedAt: Date | null
}

/**
 * Locks the Page's record for update until the transaction ends, and reads
 * its revision and archive state, so a move checks them before it writes
 * anything to the tree. Null when it is not a Page in this workspace the
 * scope reaches.
 */
export async function lockPageForUpdate(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, pageId: string): Promise<LockedPageRow | null> {
  const [row] = await tx
    .select({ revision: record.revision, archivedAt: record.archivedAt })
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.id, pageId), eq(record.type, PAGE_RECORD_TYPE)))
    .for('update')

  return row ?? null
}

/** What a tree check needs to know about a would-be parent. */
export interface LockedParentRow {
  readonly type: string
  readonly archivedAt: Date | null
}

/**
 * Locks a would-be parent's record for share until the transaction ends, and
 * reads its type and whether it is archived. An archive of it then waits for
 * the write, and one that committed first is seen. Null when it is not in
 * this workspace, or the scope does not reach it.
 */
export async function lockParentForShare(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, parentId: string): Promise<LockedParentRow | null> {
  const [row] = await tx
    .select({ type: record.type, archivedAt: record.archivedAt })
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.id, parentId)))
    .for('share')

  return row ?? null
}

export interface PagePlacement {
  readonly workspaceId: string
  readonly pageId: string
  readonly parentId: string | null
  readonly sortKey: string
}

/** Places a new Page. A missing record or parent throws on the keys. */
export async function insertPagePlacement(tx: DatabaseExecutor, placement: PagePlacement): Promise<void> {
  await tx.insert(pageTree).values({
    recordId: placement.pageId,
    workspaceId: placement.workspaceId,
    parentId: placement.parentId,
    sortKey: placement.sortKey,
  })
}

/** Moves a Page. False, changing nothing, when the scope does not reach its row. */
export async function updatePagePlacement(tx: DatabaseExecutor, scope: WorkspaceScope, placement: PagePlacement): Promise<boolean> {
  const rows = await tx
    .update(pageTree)
    .set({ parentId: placement.parentId, sortKey: placement.sortKey })
    .where(and(withinScope(scope, pageTree, placement.workspaceId), eq(pageTree.recordId, placement.pageId)))
    .returning({ id: pageTree.recordId })

  return rows.length > 0
}

/** One sibling's fresh key. */
export interface FreshSortKey {
  readonly pageId: string
  readonly sortKey: string
}

/**
 * Gives the Pages under one parent fresh keys, in one statement. The sibling
 * key constraint is checked at the end of the statement (migration 0014), so
 * an old key and a new one may meet halfway. Under the tree lock.
 *
 * Revisions are not bumped: a fresh key keeps each Page in the same place
 * among its siblings, so nothing a reader sees has changed, and bumping
 * would make every open edit of those Pages answer stale for no reason.
 */
export async function renumberSiblings(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, keys: readonly FreshSortKey[]): Promise<void> {
  if (keys.length === 0) {
    return
  }

  const values = sql.join(
    keys.map((entry) => sql`(${entry.pageId}, ${entry.sortKey})`),
    sql`, `,
  )

  await tx.execute(sql`
    update ${pageTree} set sort_key = fresh.sort_key
    from (values ${values}) as fresh(record_id, sort_key)
    where ${pageTree.recordId} = fresh.record_id and ${withinScope(scope, pageTree, workspaceId)}
  `)
}