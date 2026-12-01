import { describe, expect, it } from 'vitest'

import { CREDENTIAL_RATE_LIMITS, RATE_LIMIT_WINDOW_MS, createCredentialLimiter, createInspectableCredentialLimiter } from './credentialLimiter.ts'
import type { Credential, CredentialLimitTable, LimitDecision } from './credentialLimiter.ts'

/** The per-credential counter (VEL-549), with a fake clock. */

const SMALL_LIMITS: CredentialLimitTable = {
  api_key: { requests: 3, writes: 2 },
  account: { requests: 5, writes: 4 },
  oauth_grant: { requests: 3, writes: 2 },
}

/** A window boundary: a whole number of minutes since the epoch. */
const WINDOW_START = 30_000_000 * RATE_LIMIT_WINDOW_MS

const key: Credential = { kind: 'api_key', id: 'key-1' }

function fakeClock(start: number = WINDOW_START) {
  let now = start

  return { now: () => now, set: (value: number) => (now = value), advance: (ms: number) => (now += ms) }
}

function takeTimes(take: () => LimitDecision, times: number): readonly LimitDecision[] {
  return Array.from({ length: times }, take)
}

describe('the credential limiter', () => {
  it('allows up to the limit in a window, then refuses', () => {
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: fakeClock().now })

    const decisions = takeTimes(() => limiter.take(key, 'request'), 4)

    expect(decisions.slice(0, 3).every((decision) => decision.kind === 'allowed')).toBe(true)
    expect(decisions[3]).toMatchObject({ kind: 'refused', limit: 'request' })
  })

  it('starts again from nothing when the window rolls over', () => {
    const clock = fakeClock()
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })
    takeTimes(() => limiter.take(key, 'request'), 4)

    clock.advance(RATE_LIMIT_WINDOW_MS)

    expect(takeTimes(() => limiter.take(key, 'request'), 3).every((decision) => decision.kind === 'allowed')).toBe(true)
    expect(limiter.take(key, 'request').kind).toBe('refused')
  })

  it('aligns windows to the clock, so a request late in one window does not carry into the next', () => {
    const clock = fakeClock(WINDOW_START + RATE_LIMIT_WINDOW_MS - 1)
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })
    takeTimes(() => limiter.take(key, 'request'), 3)

    clock.advance(1)

    expect(limiter.take(key, 'request').kind).toBe('allowed')
  })

  it('gives whole seconds to the end of the window, rounded up and never under 1', () => {
    const clock = fakeClock()
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })
    takeTimes(() => limiter.take(key, 'request'), 3)

    const cases: readonly (readonly [number, number])[] = [
      [0, 60],
      [15_500, 45],
      [59_000, 1],
      [59_999, 1],
    ]

    for (const [offset, expected] of cases) {
      clock.set(WINDOW_START + offset)
      expect(limiter.take(key, 'request'), `${offset} ms into the window`).toMatchObject({ kind: 'refused', retryAfterSeconds: expected })
    }
  })

  it('counts each credential, kind and limit apart', () => {
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: fakeClock().now })
    takeTimes(() => limiter.take(key, 'request'), 3)

    expect(limiter.take(key, 'request').kind).toBe('refused')
    expect(limiter.take({ kind: 'api_key', id: 'key-2' }, 'request').kind).toBe('allowed')
    // The same id as another kind of credential is a different credential.
    expect(limiter.take({ kind: 'account', id: 'key-1' }, 'request').kind).toBe('allowed')
    expect(limiter.take(key, 'write').kind).toBe('allowed')
  })

  it('holds writes to their own, tighter limit', () => {
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: fakeClock().now })
    const account: Credential = { kind: 'account', id: 'acc-1' }

    const writes = takeTimes(() => limiter.take(account, 'write'), 5)

    expect(writes.filter((decision) => decision.kind === 'allowed')).toHaveLength(4)
    expect(writes[4]).toMatchObject({ kind: 'refused', limit: 'write' })
    expect(limiter.take(account, 'request').kind).toBe('allowed')
  })

  it('flags only the first refusal of each limit in each window', () => {
    const clock = fakeClock()
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })
    takeTimes(() => limiter.take(key, 'request'), 3)
    takeTimes(() => limiter.take(key, 'write'), 2)

    const firsts = (decisions: readonly LimitDecision[]) => decisions.map((decision) => decision.kind === 'refused' && decision.firstRefusalInWindow)

    expect(firsts(takeTimes(() => limiter.take(key, 'request'), 3))).toEqual([true, false, false])
    expect(firsts(takeTimes(() => limiter.take(key, 'write'), 2))).toEqual([true, false])

    clock.advance(RATE_LIMIT_WINDOW_MS)
    takeTimes(() => limiter.take(key, 'request'), 3)

    expect(firsts(takeTimes(() => limiter.take(key, 'request'), 2))).toEqual([true, false])
  })

  it('drops the counters of past windows', () => {
    const clock = fakeClock()
    const { limiter, trackedCounters } = createInspectableCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })

    for (let index = 0; index < 50; index += 1) {
      limiter.take({ kind: 'api_key', id: `key-${index}` }, 'request')
    }

    expect(trackedCounters()).toBe(50)

    clock.advance(RATE_LIMIT_WINDOW_MS)
    limiter.take(key, 'request')

    expect(trackedCounters()).toBe(1)
  })

  it('keeps counting in the latest window when the clock steps back', () => {
    const clock = fakeClock(WINDOW_START + RATE_LIMIT_WINDOW_MS + 5_000)
    const limiter = createCredentialLimiter({ limits: SMALL_LIMITS, now: clock.now })
    takeTimes(() => limiter.take(key, 'request'), 3)

    // Back into the previous window, then far into the past.
    clock.advance(-10_000)
    expect(limiter.take(key, 'request')).toMatchObject({ kind: 'refused', retryAfterSeconds: 60, firstRefusalInWindow: true })

    clock.advance(-10 * RATE_LIMIT_WINDOW_MS)
    expect(limiter.take(key, 'request')).toMatchObject({ kind: 'refused', retryAfterSeconds: 60, firstRefusalInWindow: false })

    // Once the clock passes the end of the latest window, counting starts again.
    clock.advance(11 * RATE_LIMIT_WINDOW_MS + 5_000)
    expect(limiter.take(key, 'request').kind).toBe('allowed')
  })

  it('refuses a window that is not a positive whole number of milliseconds', () => {
    expect(() => createCredentialLimiter({ limits: SMALL_LIMITS, now: Date.now, windowMs: 0 })).toThrow(/positive whole number/u)
    expect(() => createCredentialLimiter({ limits: SMALL_LIMITS, now: Date.now, windowMs: 1.5 })).toThrow(/positive whole number/u)
  })

  it('sets keys lower than a signed-in person, OAuth grants the same as keys, and writes lower than requests', () => {
    const { api_key: apiKey, account, oauth_grant: oauthGrant } = CREDENTIAL_RATE_LIMITS

    expect(apiKey.requests).toBeLessThan(account.requests)
    expect(apiKey.writes).toBeLessThan(account.writes)
    expect(oauthGrant).toEqual(apiKey)

    for (const limits of [apiKey, account, oauthGrant]) {
      expect(limits.writes).toBeGreaterThan(0)
      expect(limits.writes).toBeLessThan(limits.requests)
    }
  })
})
