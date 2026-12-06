import { createHmac, timingSafeEqual } from 'node:crypto'

import { z } from 'zod'

/**
 * Reading a Kelpie webhook delivery (VEL-562, ADR-0028). Pure: the clock is
 * passed in, and nothing here logs, stores or calls out.
 *
 * Kelpie signs the raw body with HMAC-SHA256 under the webhook's secret and
 * sends `Kelpie-Signature: sha256=<hex>`. During a secret rotation the header
 * holds two values, comma-separated. A delivery is accepted when any value
 * matches, compared in constant time (Source: Kelpie's
 * `modules/webhooks/signing.ts`; Documented in Kelpie's integrator guide).
 *
 * The order follows Kelpie's guide: verify the raw body, then parse it, then
 * refuse a `created_at` too old or too far ahead. The receiver dedupes on the
 * body's `id`, which the signature covers, never on the `Kelpie-Delivery`
 * header, which it does not.
 */

export const KELPIE_SIGNATURE_HEADER = 'kelpie-signature'

/** The most comma-separated values a signature header may hold. Kelpie sends one, or two during a rotation. */
const SIGNATURE_VALUES_MAX = 5

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/u

/** How old a delivery's `created_at` may be. Kelpie's guide says five minutes. */
export const KELPIE_DELIVERY_MAX_AGE_MS = 5 * 60_000

/** How far ahead of Lumen's clock a delivery's `created_at` may be. Kelpie's guide says one minute. */
export const KELPIE_DELIVERY_MAX_AHEAD_MS = 60_000

/** True when one of the header's values is the HMAC-SHA256 of `rawBody` under `secret`. A missing or malformed header is false. */
export function signatureMatches(rawBody: Uint8Array, header: string | null, secret: string): boolean {
  if (header === null) {
    return false
  }

  const values = header.split(',').map((value) => value.trim())

  if (values.length > SIGNATURE_VALUES_MAX) {
    return false
  }

  const expected = createHmac('sha256', secret).update(rawBody).digest()

  // Every value is compared, with no early exit, so the time taken does not say which one matched.
  let matched = false

  for (const value of values) {
    const hex = SIGNATURE_PATTERN.exec(value)?.[1]

    if (hex !== undefined && timingSafeEqual(Buffer.from(hex, 'hex'), expected)) {
      matched = true
    }
  }

  return matched
}

/** The events Kelpie sends (Source: Kelpie's `WEBHOOK_EVENTS`). A delivery naming another is malformed. */
export const KELPIE_DELIVERY_EVENTS = ['record.created', 'record.updated', 'record.deleted', 'form.submitted'] as const

export type KelpieDeliveryEvent = (typeof KELPIE_DELIVERY_EVENTS)[number]

const deliveryIdSchema = z.string().min(1).max(200)

// Only the fields Lumen reads. Kelpie also sends `changed_fields`, and other data on `form.submitted`.
const deliveryBodySchema = z.object({
  id: deliveryIdSchema,
  event: z.enum(KELPIE_DELIVERY_EVENTS),
  created_at: z.iso.datetime({ offset: true }),
  workspace_id: z.string().min(1).max(200),
  data: z.record(z.string(), z.unknown()),
})

const recordDataSchema = z.object({ object_type: z.string().min(1).max(100), record_id: z.string().min(1).max(200) })

/** A delivery as Lumen reads it. `record` is null for an event that is not about a record. */
export interface KelpieDelivery {
  readonly id: string
  readonly event: KelpieDeliveryEvent
  readonly createdAt: Date
  /** The Kelpie workspace the event happened in. */
  readonly kelpieWorkspaceId: string
  readonly record: { readonly objectType: string; readonly recordId: string } | null
}

/** The body as a delivery, or null when it is not JSON or not a delivery. A record event without a record is malformed. */
export function parseDelivery(rawBody: Uint8Array): KelpieDelivery | null {
  const json = parseJson(new TextDecoder('utf-8', { fatal: false }).decode(rawBody))
  const body = deliveryBodySchema.safeParse(json)

  if (!body.success) {
    return null
  }

  const createdAt = new Date(body.data.created_at)
  const common = { id: body.data.id, event: body.data.event, createdAt, kelpieWorkspaceId: body.data.workspace_id }

  if (body.data.event === 'form.submitted') {
    return { ...common, record: null }
  }

  const data = recordDataSchema.safeParse(body.data.data)

  return data.success ? { ...common, record: { objectType: data.data.object_type, recordId: data.data.record_id } } : null
}

/** True when the delivery was made within the window Kelpie's guide sets, by Lumen's clock. */
export function deliveryIsTimely(delivery: Pick<KelpieDelivery, 'createdAt'>, now: Date): boolean {
  const age = now.getTime() - delivery.createdAt.getTime()

  return age <= KELPIE_DELIVERY_MAX_AGE_MS && age >= -KELPIE_DELIVERY_MAX_AHEAD_MS
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    // A body that is not JSON is a malformed delivery, reported as null.
    if (error instanceof SyntaxError) {
      return null
    }

    throw error
  }
}
