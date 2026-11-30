import { describe, expect, it } from 'vitest'

import { evenSortKeys, InvalidSortKeyError, isSortKey, SORT_KEY_MAX_CHARACTERS, sortKeyBetween } from './sortKeys.ts'

describe('sortKeyBetween', () => {
  it('gives a first key, then keys after, before and between others', () => {
    const first = sortKeyBetween(null, null)
    const after = sortKeyBetween(first, null)
    const before = sortKeyBetween(null, first)
    const middle = sortKeyBetween(before, first)

    expect([before, middle, first, after]).toEqual([...[before, middle, first, after]].sort())
    expect(new Set([before, middle, first, after]).size).toBe(4)
  })

  it('always finds a key between two neighbours, however often it is asked', () => {
    let low = sortKeyBetween(null, null)
    const high = sortKeyBetween(low, null)

    for (let step = 0; step < 200; step += 1) {
      const next = sortKeyBetween(low, high)

      expect(isSortKey(next), next).toBe(true)
      expect(next > low && next < high, `${low} < ${next} < ${high}`).toBe(true)
      low = next
    }
  })

  it('keeps putting keys first and last', () => {
    let first = sortKeyBetween(null, null)
    let last = first

    for (let step = 0; step < 100; step += 1) {
      const before = sortKeyBetween(null, first)
      const after = sortKeyBetween(last, null)

      expect(before < first && isSortKey(before)).toBe(true)
      expect(after > last && isSortKey(after)).toBe(true)
      first = before
      last = after
    }
  })

  it('refuses keys it did not make, and pairs out of order', () => {
    expect(() => sortKeyBetween('a0', null)).toThrow(InvalidSortKeyError)
    expect(() => sortKeyBetween('B', null)).toThrow(InvalidSortKeyError)
    expect(() => sortKeyBetween('m', 'c')).toThrow(InvalidSortKeyError)
    expect(() => sortKeyBetween('m', 'm')).toThrow(InvalidSortKeyError)
  })
})

describe('evenSortKeys and the length cap', () => {
  it('refuses a key over the cap', () => {
    expect(isSortKey('i'.repeat(SORT_KEY_MAX_CHARACTERS))).toBe(true)
    expect(isSortKey('i'.repeat(SORT_KEY_MAX_CHARACTERS + 1))).toBe(false)
  })

  it('gives keys in order, all different and short', () => {
    for (const count of [0, 1, 2, 35, 36, 1_000, 5_000]) {
      const keys = evenSortKeys(count)

      expect(keys).toHaveLength(count)
      expect(new Set(keys).size).toBe(count)
      expect([...keys].sort()).toEqual(keys)
      expect(keys.every(isSortKey)).toBe(true)
      expect(keys.every((key) => key.length <= 3)).toBe(true)
    }
  })
})
