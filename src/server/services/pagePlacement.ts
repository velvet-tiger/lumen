import type { DatabaseExecutor } from '../db/connection.ts'
import { listPageAncestry, listPageSiblings } from '../db/pageTreeReads.ts'
import { lockPageTree, lockParentForShare, renumberSiblings } from '../db/pageTreeWrites.ts'
import type { PageSiblingRow } from '../db/pageTreeReads.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import { evenSortKeys, isSortKey, sortKeyBetween } from '../records/sortKeys.ts'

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
  /**
   * Where the Page sits now, for a move; undefined for a create. A reorder
   * under the same parent needs no check of the parent, so the children of
   * an archived Page can still be put in order.
   */
  readonly currentParentId?: string | null
}

/**
 * Takes the tree lock, checks the parent, and gives the Page's new key. The
 * parent is locked for share until commit, so an archive of it waits.
 * Reads only, apart from the locks.
 */
export async function placePage(tx: DatabaseExecutor, scope: WorkspaceScope, request: PlacementRequest): Promise<PlacementOutcome> {
  await lockPageTree(tx, request.workspaceId)

  if (request.parentId !== null && request.parentId !== request.currentParentId) {
    const refusal = await parentRefusal(tx, scope, request.workspaceId, request.pageId, request.parentId)

    if (refusal !== null) {
      return { kind: 'refused', refusal }
    }
  }

  const siblings = (await listPageSiblings(tx, scope, request.workspaceId, request.parentId)).filter((sibling) => sibling.id !== request.pageId)
  const index = request.beforeId === null ? siblings.length : siblings.findIndex((sibling) => sibling.id === request.beforeId)

  if (index < 0) {
    return { kind: 'refused', refusal: 'not_a_sibling' }
  }

  const keys = keysForPlacement(siblings, index)

  if (keys.renumbered.length > 0) {
    // A Page moving among its own siblings still holds its old key, which a fresh key may equal.
    // Its new key goes in the same statement, so the sibling key constraint sees both change at once.
    const moving = request.currentParentId === request.parentId ? [{ pageId: request.pageId, sortKey: keys.sortKey }] : []

    await renumberSiblings(tx, scope, request.workspaceId, [...keys.renumbered, ...moving])
  }

  return { kind: 'placed', sortKey: keys.sortKey }
}

/** The new Page's key at `index` among `siblings`, and any fresh keys the siblings need for it. */
export interface PlacementKeys {
  readonly sortKey: string
  /** Empty unless the new key would be too long: then every sibling gets a fresh key, leaving a gap at `index`. */
  readonly renumbered: readonly { readonly pageId: string; readonly sortKey: string }[]
}

/** Works out the keys for placing a Page at `index` among `siblings`, in their order. Pure. */
export function keysForPlacement(siblings: readonly PageSiblingRow[], index: number): PlacementKeys {
  const key = sortKeyBetween(siblings[index - 1]?.sortKey ?? null, siblings[index]?.sortKey ?? null)

  if (isSortKey(key)) {
    return { sortKey: key, renumbered: [] }
  }

  const fresh = evenSortKeys(siblings.length + 1)
  const freshAt = (at: number): string => {
    const found = fresh[at]

    // evenSortKeys gives one key for each sibling and the new Page.
    if (found === undefined) {
      throw new Error(`keysForPlacement: no key at ${at} for ${siblings.length} siblings`)
    }

    return found
  }

  return { sortKey: freshAt(index), renumbered: siblings.map((sibling, at) => ({ pageId: sibling.id, sortKey: freshAt(at < index ? at : at + 1) })) }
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
