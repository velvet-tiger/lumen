import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApp, testAuthConfig, testClientIp } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { SIGN_IN_LIMITS } from './createAuth.ts'

/**
 * Pins down how the sign-in rate limit treats requests with no client IP.
 *
 * Better Auth keeps counts in memory shared by the whole process, so this
 * file holds only tests that use the shared bucket. Vitest gives each file a
 * fresh module graph, so other files do not add to these counts.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function start(headers: Readonly<Record<string, string>> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: testAuthConfig.url, ...headers },
    body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
  }
}

describe('the sign-in rate limit without a client IP', () => {
  it('puts every such request, including a forwarded chain, in one bucket with the higher shared limit', async () => {
    const app = createTestApp(database.db, silentLogger)
    const shared = SIGN_IN_LIMITS.shared.sign_in
    const statuses: number[] = []

    // Half with no header and half naming loopback. Under NODE_ENV=test,
    // getIP turns a missing IP into 127.0.0.1, so these share one bucket. In
    // production a missing IP is its own "no-trusted-ip" bucket, separate
    // from 127.0.0.1, but both get the shared limit.
    for (let attempt = 0; attempt < shared; attempt += 1) {
      const headers = attempt % 2 === 0 ? {} : { 'x-forwarded-for': '127.0.0.1' }
      statuses.push((await app.request('/v1/auth/sign-in/social', start(headers))).status)
    }

    expect(shared).toBeGreaterThan(SIGN_IN_LIMITS.perClient.sign_in)
    expect(statuses.every((status) => status === 200)).toBe(true)

    // The bucket is now full for every client without an IP.
    expect((await app.request('/v1/auth/sign-in/social', start())).status).toBe(429)

    // With no trusted proxies configured (TODO(VEL-511)), Better Auth ignores
    // an x-forwarded-for holding more than one address, so a forwarded chain
    // lands in the same full bucket.
    expect((await app.request('/v1/auth/sign-in/social', start({ 'x-forwarded-for': `${testClientIp()}, 192.0.2.1` }))).status).toBe(429)

    // A client Better Auth can identify has its own bucket and is unaffected.
    expect((await app.request('/v1/auth/sign-in/social', start({ 'x-forwarded-for': testClientIp() }))).status).toBe(200)
  })
})
