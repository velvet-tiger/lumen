import { createHash } from 'node:crypto'

import { z } from 'zod'

import { IDEMPOTENCY_KEY_MAX_CHARACTERS } from '../db/schema/index.ts'
import { hasInvisibleCharacter, INVISIBLE_CHARACTER_MESSAGE } from '../records/textRules.ts'

/**
 * Idempotency keys (VEL-545, ADR-0018): the rules a create with a key follows.
 * Pure. The record service applies them; `db/idempotencyKey*.ts` stores them.
 *
 * A key belongs to the credential that sent it. Sent again within
 * `IDEMPOTENCY_KEY_LIFETIME_MS` with the same arguments, it answers with the
 * record the first create made, and makes nothing. With other arguments, or
 * for another operation, it is refused as `idempotency_key_reused`. Older
 * than that, it is free again.
 */

export { IDEMPOTENCY_KEY_MAX_CHARACTERS }

/** How long a key counts: 24 hours (decision 88). */
export const IDEMPOTENCY_KEY_LIFETIME_MS = 24 * 60 * 60 * 1000

/** A key as sent: 1 to 200 characters, none of them invisible, and not only spaces. Never trimmed: a key matches exactly. */
export const idempotencyKeySchema = z
  .string()
  .min(1, { message: 'An idempotency key cannot be empty' })
  .max(IDEMPOTENCY_KEY_MAX_CHARACTERS, { message: `Keep the idempotency key to ${IDEMPOTENCY_KEY_MAX_CHARACTERS} characters` })
  .refine((key) => key.trim() !== '', { message: 'An idempotency key needs a character besides spaces' })
  .refine((key) => !hasInvisibleCharacter(key), { message: INVISIBLE_CHARACTER_MESSAGE })

/** The time at or before which a key's row is expired, for a request at `now`. Pure. */
export function idempotencyKeyExpiredBy(now: Date): Date {
  return new Date(now.getTime() - IDEMPOTENCY_KEY_LIFETIME_MS)
}

/** True when a key row written at `createdAt` still counts at `now`. Pure. */
export function idempotencyKeyCounts(createdAt: Date, now: Date): boolean {
  return createdAt.getTime() > idempotencyKeyExpiredBy(now).getTime()
}

/** A JSON value with its object keys in order and `undefined` members left out, so equal arguments give equal text. */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue)
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, member]) => member !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))

    return Object.fromEntries(entries.map(([key, member]) => [key, canonicalValue(member)]))
  }

  return value
}

/** The text a hash is taken of: JSON with object keys sorted at every level. Pure. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value))
}

/** Hex SHA-256 of the arguments as canonical JSON. Pure. */
export function argumentsHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}
