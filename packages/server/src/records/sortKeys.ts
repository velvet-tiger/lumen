/**
 * Sort keys for siblings in the handbook tree (ADR-0012). A key is a base-36
 * fraction written with its digits only: `i` is 18/36, `i8` is 18/36 + 8/1296.
 * There is always a key between two others, so placing a page between two
 * siblings writes that page's key and nothing else.
 *
 * Keys use digits and lower-case letters, which compare in the same order as
 * text byte by byte (Postgres's "C" collation) and in JavaScript. No key ends
 * in `0`: `a` and `a0` are the same fraction, so a key ending in `0` could have
 * no key between it and the one before.
 *
 * Pure.
 */

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz'
const BASE = DIGITS.length

/** Thrown for a key this module did not make, or a pair out of order: a bug in the caller. */
export class InvalidSortKeyError extends Error {
  override readonly name = 'InvalidSortKeyError'
}

/** What a key looks like: digits and lower-case letters, never ending in `0`. The database checks the same (`db/schema/pageTree.ts`). */
export const SORT_KEY_PATTERN = '^[0-9a-z]*[1-9a-z]$'

/**
 * The longest key. Placing pages between the same two keys again and again
 * makes keys longer, so past this the siblings are given fresh keys
 * (`evenSortKeys`). Far above what any real handbook reaches.
 */
export const SORT_KEY_MAX_CHARACTERS = 64

const KEY_PATTERN = new RegExp(SORT_KEY_PATTERN, 'u')

export function isSortKey(key: string): boolean {
  return key.length <= SORT_KEY_MAX_CHARACTERS && KEY_PATTERN.test(key)
}

function digitAt(key: string, index: number): number {
  const char = key.charAt(index)

  return char === '' ? 0 : DIGITS.indexOf(char)
}

/** A key strictly between the fractions `low` (`''` is 0) and `high` (null is 1). */
function between(low: string, high: string | null): string {
  if (high !== null) {
    // Share the digits both have, then place a key between what follows.
    let shared = 0

    while (shared < high.length && digitAt(low, shared) === digitAt(high, shared)) {
      shared += 1
    }

    if (shared > 0) {
      return high.slice(0, shared) + between(low.slice(shared), high.slice(shared))
    }
  }

  const lowDigit = digitAt(low, 0)
  const highDigit = high === null ? BASE : digitAt(high, 0)

  if (highDigit - lowDigit > 1) {
    return DIGITS.charAt(Math.floor((lowDigit + highDigit) / 2))
  }

  // Neighbouring digits. A longer `high` is above its own first digit, which is above `low`.
  if (high !== null && high.length > 1) {
    return high.charAt(0)
  }

  return DIGITS.charAt(lowDigit) + between(low.slice(1), null)
}

/**
 * A key after `before` and before `after`. Null for `before` means "first",
 * null for `after` means "last". Throws when either is not a key or they are
 * out of order.
 */
export function sortKeyBetween(before: string | null, after: string | null): string {
  if ((before !== null && !isSortKey(before)) || (after !== null && !isSortKey(after))) {
    throw new InvalidSortKeyError(`sortKeyBetween: "${before}" or "${after}" is not a sort key`)
  }

  if (before !== null && after !== null && before >= after) {
    throw new InvalidSortKeyError(`sortKeyBetween: "${before}" is not before "${after}"`)
  }

  return between(before ?? '', after)
}

/**
 * `count` keys in order, spread evenly and all the same length: the
 * shortest length with room for them. For giving a parent's pages fresh keys
 * when a new key would be too long.
 */
export function evenSortKeys(count: number): readonly string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new InvalidSortKeyError(`evenSortKeys: ${count} is not a count of keys`)
  }

  let width = 1

  while (BASE ** width <= count) {
    width += 1
  }

  const span = BASE ** width

  return Array.from({ length: count }, (_unused, index) =>
    // Spread over (0, 1); trailing zeros are dropped, which keeps the value and the order.
    Math.floor(((index + 1) * span) / (count + 1))
      .toString(BASE)
      .padStart(width, '0')
      .replace(/0+$/u, ''),
  )
}
