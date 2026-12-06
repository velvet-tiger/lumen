import { z } from 'zod'

import { visibleText } from './textRules.ts'

/**
 * The contract terms a Vendor and a Contract share (VEL-608): how often we
 * are billed, how we pay, the currency, and the limits on a term and a notice
 * period. Each type keeps its own field names and titles; only the rules live
 * here, so the two never drift apart.
 */

export const BILLING_FREQUENCIES = ['monthly', 'quarterly', 'annually', 'one_off', 'usage_based'] as const

/** Ten years. A longer term or notice period is a typing mistake. */
export const CONTRACT_MONTHS_MAX = 120
export const CONTRACT_DAYS_MAX = 3_650

/** The largest contract value a record takes. A larger one is a typing mistake. */
export const CONTRACT_VALUE_MAX = 1_000_000_000

const PAYMENT_METHOD_MAX_CHARACTERS = 200

/**
 * A run of 13 to 19 digits, with any run of spaces, dots, dashes, underscores
 * or slashes between them: the length of a payment card number, written as
 * people write one. Lumen never holds card details (AGENTS.md), so such text
 * is refused. Two dates written together also match; the refusal says what
 * to write instead.
 */
const CARD_NUMBER_LIKE = /\d(?:[ ._/-]*\d){12,18}/u

/**
 * True when the text holds what looks like a card number. NFKC first, so
 * full-width and other compatibility digits count as the digits they show.
 * Pure.
 */
export function holdsCardNumber(text: string): boolean {
  return CARD_NUMBER_LIKE.test(text.normalize('NFKC'))
}

/** How we pay, as visible text that never holds a card number. Optional; add the field's title with `.meta`. */
export const paymentMethodSchema = visibleText(z.string().trim().min(1).max(PAYMENT_METHOD_MAX_CHARACTERS))
  .refine((text) => !holdsCardNumber(text), { message: 'Name how we pay, not the card number' })
  .optional()

/** A three-letter currency code, such as AUD. Optional; add the field's title with `.meta`. */
export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/u, { message: 'Use a three-letter currency code, such as AUD' })
  .optional()

/**
 * Adds an issue on `endKey` when the end date is before the start date. Both
 * are `YYYY-MM-DD` text, so comparing them as text compares them as dates.
 * Either left out: no issue. Call it from the fields schema's `superRefine`.
 */
export function checkContractDateOrder(
  fields: Readonly<Record<string, unknown>>,
  keys: { readonly startKey: string; readonly endKey: string },
  context: z.core.$RefinementCtx,
): void {
  const start = fields[keys.startKey]
  const end = fields[keys.endKey]

  if (typeof start === 'string' && typeof end === 'string' && end < start) {
    context.addIssue({ code: 'custom', path: [keys.endKey], message: 'The end date cannot be before the start date', input: end })
  }
}
