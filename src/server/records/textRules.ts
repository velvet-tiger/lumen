import { z } from 'zod'

/**
 * Rules on text that Postgres sets, checked first so a caller gets a clear
 * refusal rather than a failed query and a 500.
 */

/** The deepest nesting of arrays and objects an input may have. Far past any type's fields. */
export const INPUT_MAX_DEPTH = 64

/** Why an input cannot be stored, and where. `path` is dotted, such as `fields.summary`. */
export interface TextProblem {
  readonly path: string
  readonly message: string
}

/**
 * The first problem Postgres would have with an input, or null when there
 * is none: a string or object key holding a NUL character (U+0000), which
 * Postgres refuses in `text` and in `jsonb`; or arrays and objects nested
 * deeper than INPUT_MAX_DEPTH.
 *
 * Walks with its own stack, not recursion, so a deeply nested input is
 * refused rather than overflowing the call stack. Runs before any schema,
 * so it must be safe on anything JSON can hold. Pure.
 */
export function findTextProblem(input: unknown): TextProblem | null {
  const stack: { readonly value: unknown; readonly path: readonly string[] }[] = [{ value: input, path: [] }]

  while (stack.length > 0) {
    const next = stack.pop()

    if (next === undefined) {
      break
    }

    const { value, path } = next

    if (typeof value === 'string') {
      if (value.includes('\u0000')) {
        return { path: path.join('.'), message: 'Text may not contain the NUL character (U+0000)' }
      }

      continue
    }

    if (typeof value !== 'object' || value === null) {
      continue
    }

    if (path.length >= INPUT_MAX_DEPTH) {
      return { path: path.join('.'), message: `Nested more than ${INPUT_MAX_DEPTH} levels deep` }
    }

    const entries: readonly (readonly [string, unknown])[] = Array.isArray(value)
      ? value.map((item: unknown, index) => [String(index), item] as const)
      : Object.entries(value)

    // Pushed in reverse, so the first entry is checked first.
    for (const [key, item] of [...entries].reverse()) {
      if (key.includes('\u0000')) {
        return { path: [...path, key].join('.'), message: 'Text may not contain the NUL character (U+0000)' }
      }

      stack.push({ value: item, path: [...path, key] })
    }
  }

  return null
}

/**
 * A `YYYY-MM-DD` date Postgres can store. `z.iso.date()` allows year 0000,
 * which Postgres refuses: there is no year 0.
 */
export const storableDateSchema = z.iso.date().refine((date) => Number(date.slice(0, 4)) >= 1, { message: 'The year must be 0001 or later' })
