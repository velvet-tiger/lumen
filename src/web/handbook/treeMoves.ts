import type { HandbookPage, PageMove } from './handbookApi.ts'

/**
 * The handbook tree as the screen shows it, and the move each control sends.
 * Pure. The server checks every move again; these only keep the controls to
 * moves that make sense.
 *
 * A detached page (its parent is archived) sits at the top but is no sibling
 * of the pages there, so it takes part in no up, down, indent or outdent.
 * It can only be moved to the top for real, or dragged.
 */

export interface TreeNode {
  readonly page: HandbookPage
  readonly depth: number
  readonly children: readonly TreeNode[]
}

/** The pages as nested nodes. `pages` come in tree order, so each list keeps its order. */
export function buildTree(pages: readonly HandbookPage[]): readonly TreeNode[] {
  const byParent = new Map<string | null, HandbookPage[]>()

  for (const page of pages) {
    byParent.set(page.parentId, [...(byParent.get(page.parentId) ?? []), page])
  }

  const nodes = (parentId: string | null, depth: number): readonly TreeNode[] =>
    (byParent.get(parentId) ?? []).map((page) => ({ page, depth, children: nodes(page.id, depth + 1) }))

  return nodes(null, 0)
}

/** The pages that share `page`'s parent, `page` included, in order. Detached pages are nobody's siblings. */
function siblingsOf(pages: readonly HandbookPage[], page: HandbookPage): readonly HandbookPage[] {
  return pages.filter((candidate) => candidate.parentId === page.parentId && !candidate.detached)
}

function findPage(pages: readonly HandbookPage[], id: string): HandbookPage | null {
  return pages.find((candidate) => candidate.id === id) ?? null
}

/** True when `id` is `page` or sits anywhere under it. */
export function isWithin(pages: readonly HandbookPage[], id: string, page: HandbookPage): boolean {
  let current = findPage(pages, id)

  while (current !== null) {
    if (current.id === page.id) {
      return true
    }

    current = current.parentId === null ? null : findPage(pages, current.parentId)
  }

  return false
}

export type KeyboardMove = 'up' | 'down' | 'indent' | 'outdent'

/** The move a keyboard control sends, or null when it has nowhere to go. */
export function keyboardMove(pages: readonly HandbookPage[], page: HandbookPage, direction: KeyboardMove): PageMove | null {
  if (page.detached || page.archived) {
    return null
  }

  const siblings = siblingsOf(pages, page)
  const index = siblings.findIndex((candidate) => candidate.id === page.id)
  const previous = siblings[index - 1]

  switch (direction) {
    case 'up':
      return previous === undefined ? null : { parentId: page.parentId, beforeId: previous.id }
    case 'down':
      return index === siblings.length - 1 ? null : { parentId: page.parentId, beforeId: siblings[index + 2]?.id ?? null }
    case 'indent':
      // Becomes the last child of the page above it.
      return previous === undefined || previous.archived ? null : { parentId: previous.id, beforeId: null }
    case 'outdent':
      return outdent(pages, page)
  }
}

/** Becomes the next sibling of its parent. */
function outdent(pages: readonly HandbookPage[], page: HandbookPage): PageMove | null {
  const parent = page.parentId === null ? null : findPage(pages, page.parentId)

  if (parent === null || parent.detached) {
    return null
  }

  const aunts = siblingsOf(pages, parent)
  const index = aunts.findIndex((candidate) => candidate.id === parent.id)

  return { parentId: parent.parentId, beforeId: aunts[index + 1]?.id ?? null }
}

/** Where a drag ended: inside a page, just before a page, or at the end of the top level. */
export type DropTarget = { readonly kind: 'inside'; readonly pageId: string } | { readonly kind: 'before'; readonly pageId: string } | { readonly kind: 'end' }

/** The id dnd-kit carries for a drop target. */
export function dropTargetId(target: DropTarget): string {
  return target.kind === 'end' ? 'end' : `${target.kind}:${target.pageId}`
}

/** The drop target an id names, or null for one this screen did not make. */
export function parseDropTargetId(id: string): DropTarget | null {
  if (id === 'end') {
    return { kind: 'end' }
  }

  const [kind, pageId] = id.split(/:(.*)/su)

  return (kind === 'inside' || kind === 'before') && pageId !== undefined && pageId !== '' ? { kind, pageId } : null
}

/** The move a drop sends, or null for a drop that changes nothing or cannot be made, such as onto the page itself. */
export function dropMove(pages: readonly HandbookPage[], dragged: HandbookPage, target: DropTarget): PageMove | null {
  if (dragged.archived) {
    return null
  }

  if (target.kind === 'end') {
    return { parentId: null, beforeId: null }
  }

  const onto = findPage(pages, target.pageId)

  // Under itself or one of its own pages would be a loop. An archived page takes no new children.
  if (onto === null || isWithin(pages, onto.id, dragged) || onto.archived) {
    return null
  }

  if (target.kind === 'inside') {
    return { parentId: onto.id, beforeId: null }
  }

  if (onto.detached) {
    return null
  }

  const siblings = siblingsOf(pages, onto)
  // A detached page is nobody's sibling, so it has no next sibling to be a no-op against.
  const index = siblings.findIndex((candidate) => candidate.id === dragged.id)

  // Just before its own next sibling is where it already is.
  if (index >= 0 && siblings[index + 1]?.id === onto.id) {
    return null
  }

  // An archived page takes no new children, though its own children may be put in order.
  const parent = onto.parentId === null ? null : findPage(pages, onto.parentId)

  return parent?.archived === true && dragged.parentId !== parent.id ? null : { parentId: onto.parentId, beforeId: onto.id }
}

/** The page and each page above it, top first, as far as the person can see. */
export function ancestorsOf(pages: readonly HandbookPage[], pageId: string): readonly HandbookPage[] {
  const chain: HandbookPage[] = []
  let current = findPage(pages, pageId)

  while (current !== null && current.parentId !== null) {
    const parent = findPage(pages, current.parentId)

    if (parent === null) {
      break
    }

    chain.unshift(parent)
    current = parent
  }

  return chain
}
