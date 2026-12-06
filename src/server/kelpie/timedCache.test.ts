import { describe, expect, it } from 'vitest'

import { createTimedCache } from './timedCache.ts'

function clock(start: number): { now: () => number; advance: (ms: number) => void } {
  let current = start

  return {
    now: () => current,
    advance: (ms) => {
      current += ms
    },
  }
}

describe('the timed cache (VEL-559)', () => {
  it('returns null for a key never set', () => {
    const cache = createTimedCache<string>({ ttlMs: 1_000, maxEntries: 10, now: clock(0).now })

    expect(cache.get('missing')).toBeNull()
  })

  it('holds a value for its lifetime, and forgets it from the moment the lifetime ends', () => {
    const time = clock(1_000)
    const cache = createTimedCache<string>({ ttlMs: 1_000, maxEntries: 10, now: time.now })

    cache.set('a', 'held')

    time.advance(999)
    expect(cache.get('a')).toBe('held')

    time.advance(1)
    expect(cache.get('a')).toBeNull()
  })

  it('replaces a value and starts its lifetime again', () => {
    const time = clock(0)
    const cache = createTimedCache<string>({ ttlMs: 1_000, maxEntries: 10, now: time.now })

    cache.set('a', 'first')
    time.advance(800)
    cache.set('a', 'second')
    time.advance(800)

    expect(cache.get('a')).toBe('second')
  })

  it('keeps at most maxEntries, and drops the oldest first', () => {
    const cache = createTimedCache<number>({ ttlMs: 1_000, maxEntries: 3, now: clock(0).now })

    for (let index = 1; index <= 5; index += 1) {
      cache.set(`key-${index}`, index)
    }

    expect(cache.get('key-1')).toBeNull()
    expect(cache.get('key-2')).toBeNull()
    expect(cache.get('key-3')).toBe(3)
    expect(cache.get('key-4')).toBe(4)
    expect(cache.get('key-5')).toBe(5)
  })

  it('moves a key that is set again to the newest place, so it is not the one dropped', () => {
    const cache = createTimedCache<number>({ ttlMs: 1_000, maxEntries: 2, now: clock(0).now })

    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 3)
    cache.set('c', 4)

    expect(cache.get('a')).toBe(3)
    expect(cache.get('b')).toBeNull()
    expect(cache.get('c')).toBe(4)
  })
})
