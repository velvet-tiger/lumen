import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { checkContractDateOrder, currencySchema, holdsCardNumber, paymentMethodSchema } from './contractTerms.ts'

describe('a card number in text', () => {
  it('is found written with spaces, dashes or neither, and text that only mentions a card is kept', () => {
    for (const text of [
      '4111111111111111',
      '4111 1111 1111 1111',
      '4111-1111-1111-1111',
      'Amex 3782 822463 10005',
      'Visa 4222222222222 expires soon',
      '4111.1111.1111.1111',
      '4111  1111  1111  1111',
      '4111_1111/1111 - 1111',
      '４１１１ １１１１ １１１１ １１１１',
    ]) {
      expect(holdsCardNumber(text), text).toBe(true)
    }

    for (const text of ['Corporate card', 'Invoice, 30 days', 'Card ending 1234', 'Direct debit from account ending 987654', 'PO 2026-11-30', '123 456 789 012']) {
      expect(holdsCardNumber(text), text).toBe(false)
    }

    // Accepted: two dates written together read as one long number, and are refused.
    expect(holdsCardNumber('2026-11-30 2027-01-01')).toBe(true)
  })
})

describe('the shared contract term schemas', () => {
  it('trim a payment method, and refuse blank text or a card number', () => {
    expect(paymentMethodSchema.parse('  Invoice  ')).toBe('Invoice')
    expect(paymentMethodSchema.parse(undefined)).toBeUndefined()
    expect(paymentMethodSchema.safeParse('   ').success).toBe(false)
    expect(paymentMethodSchema.safeParse('Card 4111 1111 1111 1111').error?.issues[0]?.message).toBe('Name how we pay, not the card number')
  })

  it('take a three-letter currency code in capitals only', () => {
    expect(currencySchema.parse('AUD')).toBe('AUD')
    for (const code of ['aud', 'AU', 'AUDD', 'A1D']) {
      expect(currencySchema.safeParse(code).success, code).toBe(false)
    }
  })

  it('refuse an end date before the start date, on the end date’s key', () => {
    const schema = z
      .object({ from: z.string().optional(), to: z.string().optional() })
      .superRefine((fields, context) => checkContractDateOrder(fields, { startKey: 'from', endKey: 'to' }, context))

    expect(schema.safeParse({ from: '2027-01-01', to: '2026-12-31' }).error?.issues).toMatchObject([
      { path: ['to'], message: 'The end date cannot be before the start date' },
    ])
    expect(schema.safeParse({ from: '2027-01-01', to: '2027-01-01' }).success).toBe(true)
    expect(schema.safeParse({ to: '2026-12-31' }).success).toBe(true)
  })
})
