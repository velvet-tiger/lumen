import { describe, expect, it } from 'vitest'

import { argumentsHash, canonicalJson, IDEMPOTENCY_KEY_LIFETIME_MS, idempotencyKeyCounts } from './idempotency.ts'

/** The pure rules of idempotency keys (VEL-545, ADR-0018). */

describe('canonicalJson and argumentsHash', () => {
  it('give the same text and hash for the same arguments in any key order, leaving out undefined members', () => {
    const one = { b: 1, a: { d: [3, { z: true, y: null }], c: 'x' }, gone: undefined }
    const two = { a: { c: 'x', d: [3, { y: null, z: true }] }, b: 1 }

    expect(canonicalJson(one)).toBe('{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}')
    expect(argumentsHash(one)).toBe(argumentsHash(two))
    expect(argumentsHash(one)).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('give a different hash when a value or the order of a list changes', () => {
    expect(argumentsHash({ sources: ['a', 'b'] })).not.toBe(argumentsHash({ sources: ['b', 'a'] }))
    expect(argumentsHash({ title: 'Acme' })).not.toBe(argumentsHash({ title: 'Acme ' }))
  })
})

describe('idempotencyKeyCounts', () => {
  it('counts a key for 24 hours, and not at or after that', () => {
    const now = new Date('2026-12-01T12:00:00.000Z')

    expect(idempotencyKeyCounts(new Date(now.getTime() - IDEMPOTENCY_KEY_LIFETIME_MS + 1), now)).toBe(true)
    expect(idempotencyKeyCounts(new Date(now.getTime() - IDEMPOTENCY_KEY_LIFETIME_MS), now)).toBe(false)
  })
})
