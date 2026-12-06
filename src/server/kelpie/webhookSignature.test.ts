import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { deliveryIsTimely, KELPIE_DELIVERY_MAX_AGE_MS, KELPIE_DELIVERY_MAX_AHEAD_MS, parseDelivery, signatureMatches } from './webhookSignature.ts'

const SECRET = 'whsec_unit_test_secret'
const OTHER_SECRET = 'whsec_other_test_secret'

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function signed(body: Uint8Array, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

const BODY = bytes(
  JSON.stringify({
    id: 'evt_1',
    event: 'record.updated',
    created_at: '2026-12-06T01:02:03.000Z',
    workspace_id: 'kws_1',
    data: { object_type: 'company', record_id: 'cmp_1', changed_fields: ['name'] },
  }),
)

describe('checking a Kelpie webhook signature', () => {
  it('accepts the HMAC-SHA256 of the raw body under the secret', () => {
    expect(signatureMatches(BODY, signed(BODY), SECRET)).toBe(true)
  })

  it('refuses a signature made with another secret', () => {
    expect(signatureMatches(BODY, signed(BODY, OTHER_SECRET), SECRET)).toBe(false)
  })

  it('refuses a missing header, an empty one, and one without the sha256 prefix', () => {
    const hex = signed(BODY).slice('sha256='.length)

    expect(signatureMatches(BODY, null, SECRET)).toBe(false)
    expect(signatureMatches(BODY, '', SECRET)).toBe(false)
    expect(signatureMatches(BODY, hex, SECRET)).toBe(false)
    expect(signatureMatches(BODY, `sha1=${hex}`, SECRET)).toBe(false)
  })

  it('refuses a body changed after signing, even by one byte', () => {
    const tampered = new Uint8Array(BODY)
    tampered[10] = (tampered[10] ?? 0) ^ 1

    expect(signatureMatches(tampered, signed(BODY), SECRET)).toBe(false)
  })

  it('accepts either value of a rotation pair, in either order', () => {
    expect(signatureMatches(BODY, `${signed(BODY, OTHER_SECRET)}, ${signed(BODY)}`, SECRET)).toBe(true)
    expect(signatureMatches(BODY, `${signed(BODY)},${signed(BODY, OTHER_SECRET)}`, SECRET)).toBe(true)
  })

  it('refuses a header with more values than a rotation sends', () => {
    const wrong = signed(BODY, OTHER_SECRET)

    expect(signatureMatches(BODY, [wrong, wrong, wrong, wrong, wrong, signed(BODY)].join(','), SECRET)).toBe(false)
  })

  it('refuses upper-case or short hex', () => {
    expect(signatureMatches(BODY, signed(BODY).toUpperCase().replace('SHA256=', 'sha256='), SECRET)).toBe(false)
    expect(signatureMatches(BODY, signed(BODY).slice(0, -2), SECRET)).toBe(false)
  })
})

describe('reading a Kelpie webhook delivery', () => {
  it('reads a record event', () => {
    expect(parseDelivery(BODY)).toEqual({
      id: 'evt_1',
      event: 'record.updated',
      createdAt: new Date('2026-12-06T01:02:03.000Z'),
      kelpieWorkspaceId: 'kws_1',
      record: { objectType: 'company', recordId: 'cmp_1' },
    })
  })

  it('reads a form submission as a delivery with no record', () => {
    const body = bytes(JSON.stringify({ id: 'evt_2', event: 'form.submitted', created_at: '2026-12-06T01:02:03Z', workspace_id: 'kws_1', data: { form_id: 'frm_1' } }))

    expect(parseDelivery(body)?.record).toBeNull()
  })

  it('refuses a body that is not JSON, an unknown event, and a record event with no record', () => {
    expect(parseDelivery(bytes('not json'))).toBeNull()
    expect(parseDelivery(bytes(JSON.stringify({ id: 'evt_3', event: 'record.merged', created_at: '2026-12-06T01:02:03Z', workspace_id: 'kws_1', data: {} })))).toBeNull()
    expect(parseDelivery(bytes(JSON.stringify({ id: 'evt_4', event: 'record.deleted', created_at: '2026-12-06T01:02:03Z', workspace_id: 'kws_1', data: {} })))).toBeNull()
  })

  it('refuses a time without an offset, and a missing id', () => {
    expect(parseDelivery(bytes(JSON.stringify({ id: 'evt_5', event: 'record.updated', created_at: 'yesterday', workspace_id: 'kws_1', data: { object_type: 'deal', record_id: 'dl_1' } })))).toBeNull()
    expect(parseDelivery(bytes(JSON.stringify({ event: 'record.updated', created_at: '2026-12-06T01:02:03Z', workspace_id: 'kws_1', data: { object_type: 'deal', record_id: 'dl_1' } })))).toBeNull()
  })
})

describe('the time window for a delivery', () => {
  const now = new Date('2026-12-06T10:00:00.000Z')

  it('accepts a delivery up to five minutes old and up to one minute ahead', () => {
    expect(deliveryIsTimely({ createdAt: new Date(now.getTime() - KELPIE_DELIVERY_MAX_AGE_MS) }, now)).toBe(true)
    expect(deliveryIsTimely({ createdAt: new Date(now.getTime() + KELPIE_DELIVERY_MAX_AHEAD_MS) }, now)).toBe(true)
    expect(deliveryIsTimely({ createdAt: now }, now)).toBe(true)
  })

  it('refuses a delivery older than five minutes or more than a minute ahead', () => {
    expect(deliveryIsTimely({ createdAt: new Date(now.getTime() - KELPIE_DELIVERY_MAX_AGE_MS - 1) }, now)).toBe(false)
    expect(deliveryIsTimely({ createdAt: new Date(now.getTime() + KELPIE_DELIVERY_MAX_AHEAD_MS + 1) }, now)).toBe(false)
  })
})
