import { describe, expect, it } from 'vitest'

import type { HandbookPage } from './handbookApi.ts'
import { ancestorsOf, buildTree, dropMove, dropTargetId, keyboardMove, parseDropTargetId } from './treeMoves.ts'

function page(id: string, parentId: string | null, overrides: Partial<HandbookPage> = {}): HandbookPage {
  return { id, title: id.toUpperCase(), slug: id, status: 'published', kind: null, parentId, detached: false, archived: false, revision: 1, tags: [], ...overrides }
}

// a
//   a1
//   a2
// b
// c
// d (detached: its parent is archived)
const pages = [page('a', null), page('a1', 'a'), page('a2', 'a'), page('b', null), page('c', null), page('d', null, { detached: true })]
const byId = (id: string): HandbookPage => pages.find((candidate) => candidate.id === id) ?? page(id, null)

describe('the handbook tree', () => {
  it('nests pages under their parents, in order', () => {
    const tree = buildTree(pages)

    expect(tree.map((node) => node.page.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(tree[0]?.children.map((node) => [node.page.id, node.depth])).toEqual([
      ['a1', 1],
      ['a2', 1],
    ])
  })

  it('moves up and down among siblings, and stops at either end', () => {
    expect(keyboardMove(pages, byId('b'), 'up')).toEqual({ parentId: null, beforeId: 'a' })
    expect(keyboardMove(pages, byId('a'), 'up')).toBeNull()
    expect(keyboardMove(pages, byId('a'), 'down')).toEqual({ parentId: null, beforeId: 'c' })
    expect(keyboardMove(pages, byId('b'), 'down')).toEqual({ parentId: null, beforeId: null })
    expect(keyboardMove(pages, byId('c'), 'down')).toBeNull()
    expect(keyboardMove(pages, byId('a1'), 'down')).toEqual({ parentId: 'a', beforeId: null })
  })

  it('indents under the page above, and outdents to just after the parent', () => {
    expect(keyboardMove(pages, byId('b'), 'indent')).toEqual({ parentId: 'a', beforeId: null })
    expect(keyboardMove(pages, byId('a'), 'indent')).toBeNull()
    expect(keyboardMove(pages, byId('a2'), 'indent')).toEqual({ parentId: 'a1', beforeId: null })
    expect(keyboardMove(pages, byId('a1'), 'outdent')).toEqual({ parentId: null, beforeId: 'b' })
    expect(keyboardMove(pages, byId('b'), 'outdent')).toBeNull()
  })

  it('gives a detached page no keyboard moves', () => {
    for (const direction of ['up', 'down', 'indent', 'outdent'] as const) {
      expect(keyboardMove(pages, byId('d'), direction)).toBeNull()
    }
  })

  it('turns a drop into a move, and refuses a drop under the page itself or its own pages', () => {
    expect(dropMove(pages, byId('c'), { kind: 'inside', pageId: 'a1' })).toEqual({ parentId: 'a1', beforeId: null })
    expect(dropMove(pages, byId('c'), { kind: 'before', pageId: 'a2' })).toEqual({ parentId: 'a', beforeId: 'a2' })
    expect(dropMove(pages, byId('a1'), { kind: 'end' })).toEqual({ parentId: null, beforeId: null })
    expect(dropMove(pages, byId('a'), { kind: 'inside', pageId: 'a1' })).toBeNull()
    expect(dropMove(pages, byId('a'), { kind: 'inside', pageId: 'a' })).toBeNull()
    expect(dropMove(pages, byId('b'), { kind: 'before', pageId: 'd' })).toBeNull()
  })

  it('round-trips drop target ids, and refuses ids it did not make', () => {
    for (const target of [{ kind: 'inside', pageId: 'x:y' }, { kind: 'before', pageId: 'a' }, { kind: 'end' }] as const) {
      expect(parseDropTargetId(dropTargetId(target))).toEqual(target)
    }

    expect(parseDropTargetId('nowhere:a')).toBeNull()
    expect(parseDropTargetId('inside:')).toBeNull()
  })

  it('walks up to the top for a breadcrumb', () => {
    expect(ancestorsOf(pages, 'a2').map((p) => p.id)).toEqual(['a'])
    expect(ancestorsOf(pages, 'a').map((p) => p.id)).toEqual([])
  })
})
