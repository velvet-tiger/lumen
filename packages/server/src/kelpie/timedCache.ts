/**
 * An in-memory cache whose entries expire after a fixed lifetime (VEL-559).
 * It holds what the outside system said for a short time, so a busy page does
 * not call Kelpie for every view. Nothing is written to disk, so a restart
 * empties it.
 *
 * Expired entries are swept on every write, so an answer is never held past
 * its lifetime, and the number of entries stays at or under `maxEntries`.
 * The clock is passed in, so a test can move time on without waiting.
 */

export interface TimedCacheOptions {
  /** How long an entry lives after it is set, in milliseconds. */
  readonly ttlMs: number
  /** The most entries held at once. The oldest go first. */
  readonly maxEntries: number
  /** Milliseconds since the epoch, or any other clock that only moves forward. */
  readonly now: () => number
}

export interface TimedCache<Value> {
  /** The value set under `key`, or null when none is set or its lifetime has passed. */
  readonly get: (key: string) => Value | null
  /** Sets `key` to `value` for one lifetime, replacing any earlier value. */
  readonly set: (key: string, value: Value) => void
}

interface Entry<Value> {
  readonly value: Value
  readonly expiresAt: number
}

/** A cache with the lifetime and size limit in `options`. Pure apart from its own map. */
export function createTimedCache<Value>(options: TimedCacheOptions): TimedCache<Value> {
  const entries = new Map<string, Entry<Value>>()

  return {
    get(key) {
      const entry = entries.get(key)

      if (entry === undefined) {
        return null
      }

      if (options.now() >= entry.expiresAt) {
        entries.delete(key)
        return null
      }

      return entry.value
    },

    set(key, value) {
      const now = options.now()

      for (const [existing, entry] of entries) {
        if (now >= entry.expiresAt) {
          entries.delete(existing)
        }
      }

      entries.delete(key)
      entries.set(key, { value, expiresAt: now + options.ttlMs })

      for (const oldest of entries.keys()) {
        if (entries.size <= options.maxEntries) {
          break
        }

        entries.delete(oldest)
      }
    },
  }
}
