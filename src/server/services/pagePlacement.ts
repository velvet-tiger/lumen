import type { DatabaseExecutor } from '../db/connection.ts'
import { listPageAncestry, listPageSiblings } from '../db/pageTreeReads.ts'
import { lockPageTree, lockParentForShare } from '../db/pageTreeWrites.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import { sortKeyBetween } from '../records/sortKeys.ts'

/**
 * Where a Page goes in its workspace's handbook tree (ADR-0012), worked out
 * inside the write's transaction, under the tree lock. Shared by a Page's
 * create (`services/records.ts`) and a move (`services/handbook.ts`).
 */

export type PlacementRefusal =
  /** The parent is not a Page in this workspace, or the caller cannot reach it. */
  | 'invalid_parent'
  /** The parent is archived. */
  | 'archived_parent'
  /** The parent is the Page, or sits under it. */
  | 'page_cycle'
  /** `beforeId` is not a Page directly under the parent. */
  | 'not_a_sibling'

export type PlacementOutcome = { readonly kind: 'placed'; readonly sortKey: string } | { readonly kind: 'refused'; readonly refusal: PlacementRefusal }

export interface PlacementRequest {
  readonly workspaceId: string
  /** The Page being placed. For a create, its id before it is inserted. */
  readonly pageId: string
  readonly parentId: string | null
  /** Place it just before this sibling. Null: last. */
  readonly beforeId: string | null
}

/**
 * Takes the tree lock, checks the parent, and gives the Page's new key. The
 * parent is locked for share until commit, so an archive of it waits.
 * Reads only, apart from the locks.
 */
export async function placePage(tx: DatabaseExecutor, scope: WorkspaceScope, request: PlacementRequest): Promise<PlacementOutcome> {
  await lockPageTree(tx, request.workspaceId)

  if (request.parentId !== null) {
    const refusal = await parentRefusal(tx, scope, request.workspaceId, request.pageId, request.parentId)

    if (refusal !== null) {
      return { kind: 'refused', refusal }
    }
  }

  const siblings = (await listPageSiblings(tx, scope, request.workspaceId, request.parentId)).filter((sibling) => sibling.id !== request.pageId)

  if (request.beforeId === null) {
    return { kind: 'placed', sortKey: sortKeyBetween(siblings.at(-1)?.sortKey ?? null, null) }
  }

  const index = siblings.findIndex((sibling) => sibling.id === request.beforeId)
  const before = siblings[index]

  if (before === undefined) {
    return { kind: 'refused', refusal: 'not_a_sibling' }
  }

  return { kind: 'placed', sortKey: sortKeyBetween(siblings[index - 1]?.sortKey ?? null, before.sortKey) }
}

async function parentRefusal(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, pageId: string, parentId: string): Promise<PlacementRefusal | null> {
  if (parentId === pageId) {
    return 'page_cycle'
  }

  const parent = await lockParentForShare(tx, scope, workspaceId, parentId)

  if (parent === null || parent.type !== PAGE_RECORD_TYPE) {
    return 'invalid_parent'
  }

  if (parent.archivedAt !== null) {
    return 'archived_parent'
  }

  // Under the tree lock, so no other move can change the ancestry before this one commits.
  const ancestry = await listPageAncestry(tx, scope, workspaceId, parentId)

  return ancestry.includes(pageId) ? 'page_cycle' : null
}
