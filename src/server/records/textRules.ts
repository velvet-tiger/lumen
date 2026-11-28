import { z } from 'zod'

/**
 * Rules on text that Postgres sets, checked first so a caller gets a clear
 * refusal rather than a failed query and a 500.
 */

/**
 * The dotted path of the first string, or object key, holding a NUL
 * character (U+0000), or null when there is none. Postgres refuses NUL in
 * `text` and in `jsonb`. Walks arrays and plain objects. Pure.
 */
export function findNul(value: unknown, path: readonly string[] = []): string | null {
  if (typeof value === 'string') {
    return value.includes('\u0000') ? path.join('.') : null
  }

  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = findNul(item, [...path, String(index)])

      if (found !== null) {
        return found
      }
    }

    return null
  }

  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const keyPath = [...path, key]
      const found = key.includes('\u0000') ? keyPath.join('.') : findNul(item, keyPath)

      if (found !== null) {
        return found
      }
    }
  }

  return null
}

/**
 * A `YYYY-MM-DD` date Postgres can store. `z.iso.date()` allows year 0000,
 * which Postgres refuses: there is no year 0.
 */
export const storableDateSchema = z.iso.date().refine((date) => Number(date.slice(0, 4)) >= 1, { message: 'The year must be 0001 or later' })
