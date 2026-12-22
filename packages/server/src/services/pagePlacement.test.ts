import { describe, expect, it } from 'vitest'

import { isSortKey, SORT_KEY_MAX_CHARACTERS } from '../records/sortKeys.ts'
import { keysForPlacement } from './pagePlacement.ts'

/** The new Page's key at `index`, with every sibling's key after the placement, in order. */
function placedOrder(siblings: readonly { readonly id: string; readonly sortKey: string }[], index: number): readonly [string, string][] {
  const keys = keysForPlacement(siblings, index)
  const fresh = new Map(keys.renumbered.map((entry) => [entry.pageId, entry.sortKey]))
  const after = siblings.map((sibling) => [sibling.id, fresh.get(sibling.id) ?? sibling.sortKey] as [string, string])

  return [...after, ['new', keys.sortKey] as [string, string]].sort((a, b) => (a[1] < b[1] ? -1 : 1))
}

describe('keysForPlacement', () => {
  it('writes only the new key while it fits', () => {
    expect(keysForPlacement([{ id: 'a', sortKey: 'i' }], 1)).toEqual({ sortKey: 'r', renumbered: [] })
  })

  it('gives every sibling a fresh key, in the same order, when the new key would be too long', () => {
    const low = `${'0'.repeat(SORT_KEY_MAX_CHARACTERS - 1)}1`
    const siblings = [
      { id: 'a', sortKey: low },
      { id: 'b', sortKey: `${'0'.repeat(SORT_KEY_MAX_CHARACTERS - 1)}2` },
      { id: 'c', sortKey: 'i' },
    ]

    const keys = keysForPlacement(siblings, 1)

    expect(keys.renumbered).toHaveLength(3)
    expect([keys.sortKey, ...keys.renumbered.map((entry) => entry.sortKey)].every(isSortKey)).toBe(true)
    expect(placedOrder(siblings, 1).map(([id]) => id)).toEqual(['a', 'new', 'b', 'c'])
  })
})
