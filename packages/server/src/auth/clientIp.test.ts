import { request } from 'node:http'
import type { AddressInfo } from 'node:net'

import { serve } from '@hono/node-server'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { session } from '../db/schema/index.ts'
import { auditEntriesMentioning } from '../testing/audit.ts'
import { createTestApp, signInWithGoogle, testAuthConfig, testClientIp, uniqueEmail, workspaceClaims } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { TEST_REDIRECT_URI } from '../testing/oauth.ts'
import { CLIENT_IP_HEADER_INTERNAL, clientIpSourceOf, createClientIpResolver, invalidTrustedProxies, warnOfUnknownClientIp, withClientIp } from './clientIp.ts'
import type { ClientIpSource } from './clientIp.ts'
import { SIGN_IN_LIMITS } from './createAuth.ts'
import { createInvitation } from './invitations.ts'

function headers(value?: string, name = 'x-forwarded-for'): Headers {
  return new Headers(value === undefined ? {} : { [name]: value })
}

describe('clientIpSourceOf', () => {
  const http = 'http://localhost:3000'
  const https = 'https://lumen.example.com'

  it.each<[string, Parameters<typeof clientIpSourceOf>[0], ClientIpSource]>([
    ['http and no setting', { publicUrl: http, header: null, trustedProxies: [] }, { kind: 'connection' }],
    ['https and no setting', { publicUrl: https, header: null, trustedProxies: [] }, { kind: 'unknown' }],
    ['a header only', { publicUrl: https, header: 'x-real-ip', trustedProxies: [] }, { kind: 'header', header: 'x-real-ip' }],
    ['proxies only', { publicUrl: https, header: null, trustedProxies: ['192.0.2.1'] }, { kind: 'trusted_proxies', header: 'x-forwarded-for', proxies: ['192.0.2.1'] }],
    ['both', { publicUrl: http, header: 'x-real-ip', trustedProxies: ['192.0.2.1'] }, { kind: 'trusted_proxies', header: 'x-real-ip', proxies: ['192.0.2.1'] }],
  ])('reads %s', (_, settings, expected) => {
    expect(clientIpSourceOf(settings)).toEqual(expected)
  })
})

describe('createClientIpResolver', () => {
  it('uses the connection, whatever the headers claim', () => {
    const resolve = createClientIpResolver({ kind: 'connection' })

    expect(resolve('198.51.100.7', headers('203.0.113.9'))).toBe('198.51.100.7')
    expect(resolve('fe80::1%en0', headers())).toBe('fe80::1')
    expect(resolve(undefined, headers('203.0.113.9'))).toBeNull()
  })

  it('gives nothing when the proxy is not described', () => {
    expect(createClientIpResolver({ kind: 'unknown' })('198.51.100.7', headers('203.0.113.9'))).toBeNull()
  })

  it('reads a header alone only when it holds one address', () => {
    const resolve = createClientIpResolver({ kind: 'header', header: 'x-real-ip' })

    expect(resolve('198.51.100.7', headers('203.0.113.9', 'x-real-ip'))).toBe('203.0.113.9')
    expect(resolve('198.51.100.7', headers('203.0.113.9, 203.0.113.10', 'x-real-ip'))).toBeNull()
    expect(resolve('198.51.100.7', headers('not-an-address', 'x-real-ip'))).toBeNull()
    expect(resolve('198.51.100.7', headers('203.0.113.9'))).toBeNull()
  })

  describe('behind trusted proxies', () => {
    const resolve = createClientIpResolver({ kind: 'trusted_proxies', header: 'x-forwarded-for', proxies: ['10.0.0.0/8', '192.0.2.1', '2001:db8:1::/48'] })

    it.each([
      ['one hop', '10.0.0.1', '203.0.113.9', '203.0.113.9'],
      ['a chain of trusted hops', '10.0.0.1', '203.0.113.9, 192.0.2.1, 10.2.3.4', '203.0.113.9'],
      ['a forged entry on the left', '10.0.0.1', '198.51.100.1, 203.0.113.9, 192.0.2.1', '203.0.113.9'],
      ['a proxy a dual-stack socket reports as mapped IPv6', '::ffff:10.0.0.1', '203.0.113.9', '203.0.113.9'],
      ['an IPv6 proxy', '2001:db8:1::5', '203.0.113.9', '203.0.113.9'],
    ])('finds the client through %s', (_, peer, value, expected) => {
      expect(resolve(peer, headers(value))).toBe(expected)
    })

    it('ignores the header on a connection from anywhere else', () => {
      expect(resolve('198.51.100.7', headers('203.0.113.9'))).toBe('198.51.100.7')
      expect(resolve(undefined, headers('203.0.113.9'))).toBeNull()
    })

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['malformed', '203.0.113.9, unknown'],
      ['only proxies', '10.1.1.1, 192.0.2.1'],
    ])('gives nothing, not the proxy’s address, when the header is %s', (_, value) => {
      expect(resolve('10.0.0.1', headers(value))).toBeNull()
    })
  })
})

describe('invalidTrustedProxies', () => {
  it('names each entry that is neither an address nor a range', () => {
    expect(invalidTrustedProxies(['10.0.0.0/8', '192.0.2.1', '2001:db8::/32', '10.0.0.0/33', 'proxy.internal', ''])).toEqual(['10.0.0.0/33', 'proxy.internal', ''])
  })
})

describe('withClientIp', () => {
  it('replaces or removes the internal header a client sent, and keeps the rest of the request', async () => {
    const abort = new AbortController()
    const forged = () => new Request('http://localhost/x', { method: 'POST', headers: { [CLIENT_IP_HEADER_INTERNAL]: '203.0.113.9', cookie: 'a=b' }, body: 'hello', signal: abort.signal })
    const named = withClientIp(forged(), '198.51.100.7')
    const unnamed = withClientIp(forged(), null)

    expect(named.headers.get(CLIENT_IP_HEADER_INTERNAL)).toBe('198.51.100.7')
    expect(unnamed.headers.has(CLIENT_IP_HEADER_INTERNAL)).toBe(false)
    expect([named.method, named.headers.get('cookie'), await named.text()]).toEqual(['POST', 'a=b', 'hello'])
    abort.abort()
    expect(named.signal.aborted).toBe(true)
  })
})

describe('warnOfUnknownClientIp', () => {
  it('names both settings, and is silent when one describes the proxy', () => {
    const { logger, lines } = createRecordingLogger()

    warnOfUnknownClientIp({ kind: 'connection' }, logger)
    warnOfUnknownClientIp({ kind: 'header', header: 'x-real-ip' }, logger)
    expect(lines).toEqual([])

    warnOfUnknownClientIp({ kind: 'unknown' }, logger)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'warn' })
    expect(lines[0]).toContain('TRUSTED_PROXIES')
    expect(lines[0]).toContain('CLIENT_IP_HEADER')
  })
})

/**
 * The app on a real port, because only a real connection has an address. Every
 * request here comes from 127.0.0.1, which stands for the last proxy.
 */
describe('over a real connection', () => {
  let database: TestDatabase
  const closers: (() => Promise<void>)[] = []

  beforeAll(async () => {
    database = await connectTestDatabase()
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await Promise.all(closers.splice(0).map((close) => close()))
  })

  afterAll(async () => {
    await database.close()
  })

  /** Serves the test app and answers with its port. */
  async function listen(source: ClientIpSource): Promise<number> {
    const app = createTestApp(database.db, silentLogger, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, source)

    return new Promise((resolve) => {
      const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info: AddressInfo) => resolve(info.port))
      closers.push(() => new Promise((done, reject) => server.close((error) => (error ? reject(error) : done()))))
    })
  }

  /** One HTTP request. Not `fetch`, which the sign-in helper stubs. */
  function send(port: number, path: string, init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body: string }): Promise<Response> {
    return new Promise((resolve, reject) => {
      const outgoing = request({ host: '127.0.0.1', port, path, method: init.method, headers: init.headers, agent: false }, (incoming) => {
        const chunks: Buffer[] = []
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
        incoming.on('error', reject)
        incoming.on('end', () => {
          const received = new Headers()

          for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
            received.append(incoming.rawHeaders[index] ?? '', incoming.rawHeaders[index + 1] ?? '')
          }

          resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers: received }))
        })
      })
      outgoing.on('error', reject)
      outgoing.end(init.body)
    })
  }

  async function startSignIn(port: number, sent: Readonly<Record<string, string>>): Promise<number> {
    const response = await send(port, '/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url, ...sent },
      body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
    })

    return response.status
  }

  const behindProxies: ClientIpSource = { kind: 'trusted_proxies', header: 'x-forwarded-for', proxies: ['127.0.0.1', '192.0.2.0/24'] }

  it('gives each client behind a proxy chain its own bucket, which a forged entry does not change', async () => {
    const port = await listen(behindProxies)
    const client = testClientIp()

    for (let attempt = 0; attempt < SIGN_IN_LIMITS.perClient.sign_in; attempt += 1) {
      // A new forged address, and a forged internal header, each time.
      expect(await startSignIn(port, { 'x-forwarded-for': `${testClientIp()}, ${client}, 192.0.2.10`, [CLIENT_IP_HEADER_INTERNAL]: testClientIp() })).toBe(200)
    }

    expect(await startSignIn(port, { 'x-forwarded-for': `${testClientIp()}, ${client}, 192.0.2.10`, [CLIENT_IP_HEADER_INTERNAL]: testClientIp() })).toBe(429)
    expect(await startSignIn(port, { 'x-forwarded-for': `${testClientIp()}, 192.0.2.10` })).toBe(200)
  })

  it('reads a header the settings name, and not x-forwarded-for', async () => {
    const port = await listen({ kind: 'header', header: 'x-real-ip' })
    const client = testClientIp()

    for (let attempt = 0; attempt < SIGN_IN_LIMITS.perClient.sign_in; attempt += 1) {
      expect(await startSignIn(port, { 'x-real-ip': client, 'x-forwarded-for': testClientIp() })).toBe(200)
    }

    expect(await startSignIn(port, { 'x-real-ip': client, 'x-forwarded-for': testClientIp() })).toBe(429)
    expect(await startSignIn(port, { 'x-real-ip': testClientIp() })).toBe(200)
  })

  it('limits open client registration by the same address, and passes the body on', async () => {
    const port = await listen(behindProxies)
    const client = testClientIp()
    const register = async (address: string) =>
      (
        await send(port, '/v1/auth/oauth2/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `${testClientIp()}, ${address}` },
          body: JSON.stringify({ redirect_uris: [TEST_REDIRECT_URI], token_endpoint_auth_method: 'none', client_name: 'Flood' }),
        })
      ).status

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await register(client)).toBe(201)
    }

    expect(await register(client)).toBe(429)
    expect(await register(testClientIp())).toBe(201)
  })

  it('records the same resolved address for a session and a refused sign-in', async () => {
    const port = await listen(behindProxies)
    // A proxy that appends: the sign-in helper's address becomes the client it saw, after one the client forged.
    const proxy = new Hono()
    proxy.all('*', async (c) => {
      const forwarded = `198.51.100.99, ${c.req.header('x-forwarded-for') ?? ''}, 192.0.2.10`
      const url = new URL(c.req.url)

      return send(port, `${url.pathname}${url.search}`, { method: c.req.method, headers: { ...c.req.header(), 'x-forwarded-for': forwarded }, body: await c.req.text() })
    })
    const invited = uniqueEmail('client-ip')
    const refused = uniqueEmail('client-ip-refused')
    const clientIp = testClientIp()
    await createInvitation(database.db, { email: invited, invitedBy: null })

    expect((await signInWithGoogle(proxy, workspaceClaims(invited), { clientIp })).location.searchParams.get('error')).toBeNull()
    expect((await signInWithGoogle(proxy, workspaceClaims(refused), { clientIp })).location.searchParams.get('error')).toBe('not_invited')

    const signedIn = (await auditEntriesMentioning(database.db, invited)).find((entry) => entry.action === 'auth.signed_in')
    const [stored] = await database.db.select({ ipAddress: session.ipAddress }).from(session).where(eq(session.id, signedIn?.targetId ?? ''))
    const refusal = (await auditEntriesMentioning(database.db, refused)).find((entry) => entry.action === 'auth.sign_in_refused')

    expect([signedIn?.ipAddress, stored?.ipAddress, refusal?.ipAddress]).toEqual([clientIp, clientIp, clientIp])
  })

  // Last: these two fill the bucket every request without a usable address shares.
  it('counts by the connection with no proxy, so a forged header does not change the bucket', async () => {
    const port = await listen({ kind: 'connection' })
    const statuses: number[] = []

    // The connection is loopback, which has the higher shared limit.
    for (let attempt = 0; attempt <= SIGN_IN_LIMITS.shared.sign_in; attempt += 1) {
      const forged = testClientIp()
      statuses.push(await startSignIn(port, { 'x-forwarded-for': forged, [CLIENT_IP_HEADER_INTERNAL]: forged }))
    }

    expect(statuses.slice(0, -1).every((status) => status === 200)).toBe(true)
    expect(statuses.at(-1)).toBe(429)
  })

  it('puts every request in the shared bucket when no setting describes the proxy', async () => {
    const port = await listen({ kind: 'unknown' })

    expect(await startSignIn(port, { 'x-forwarded-for': testClientIp(), [CLIENT_IP_HEADER_INTERNAL]: testClientIp() })).toBe(429)
  })
})
