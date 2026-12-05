import { createSecretCipher } from '../crypto/secretCipher.ts'
import type { Database } from '../db/connection.ts'
import type { KelpieClient } from '../kelpie/kelpieClient.ts'
import { createKelpieConnectionService } from '../services/kelpieConnections.ts'
import type { KelpieConnectionService } from '../services/kelpieConnections.ts'
import { silentLogger } from './logger.ts'

/**
 * Kelpie for tests, with no network. The key sealing the saved Kelpie keys is
 * a fixed test value. It seals only test keys, so it is not a secret.
 */

export const TEST_SECRET_ENCRYPTION_KEY = Buffer.alloc(32, 0x42)

/** The workspace a fake Kelpie reports by default. */
export const FAKE_KELPIE_WORKSPACE = { id: 'kelpie-ws-test-1', name: 'Fake Kelpie Workspace' } as const

/** A Kelpie client for a test that never checks a key. A check here is a test bug, so it rejects. */
export const refusingKelpieClient: KelpieClient = {
  check: () => Promise.reject(new Error('refusingKelpieClient: a test checked a Kelpie key without passing a client for it')),
}

/** The connection service over a test database, sealing with the test key and checking with `client`. */
export function testKelpieService(db: Database, client: KelpieClient = refusingKelpieClient): KelpieConnectionService {
  return createKelpieConnectionService({
    db,
    cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
    client,
    logger: silentLogger,
    now: () => new Date(),
  })
}

/** What a fake Kelpie answers. Each part answers 200 unless a test changes it. */
export interface FakeKelpieOptions {
  /** The workspace `workspace_get` reports. Defaults to FAKE_KELPIE_WORKSPACE. */
  readonly workspace?: { readonly id: string; readonly name: string }
  /** The text `workspace_get` returns, when a test needs a body other than the workspace. Overrides `workspace`. */
  readonly workspaceText?: string
  readonly mcpStatus?: number
  readonly membersStatus?: number
  readonly companiesStatus?: number
}

/** One request a fake Kelpie received. */
export interface KelpieCall {
  readonly method: string
  readonly url: string
  readonly authorization: string | null
}

export interface FakeKelpie {
  readonly fetch: typeof fetch
  readonly calls: readonly KelpieCall[]
}

/**
 * A stand-in for Kelpie Cloud's three checked endpoints. Any other request
 * rejects, so a check that strays off its path fails the test.
 */
export function fakeKelpie(options: FakeKelpieOptions = {}): FakeKelpie {
  const calls: KelpieCall[] = []

  const answer = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString()
    const method = init?.method ?? 'GET'
    const authorization = new Headers(init?.headers).get('authorization')
    calls.push({ method, url, authorization })

    const { pathname } = new URL(url)

    if (pathname === '/mcp') {
      const text = options.workspaceText ?? JSON.stringify(options.workspace ?? FAKE_KELPIE_WORKSPACE)
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } }, { status: options.mcpStatus ?? 200 }))
    }

    if (/^\/v1\/workspaces\/[^/]+\/members$/u.test(pathname)) {
      return Promise.resolve(Response.json({ data: [] }, { status: options.membersStatus ?? 200 }))
    }

    if (pathname === '/v1/companies') {
      return Promise.resolve(Response.json({ data: [] }, { status: options.companiesStatus ?? 200 }))
    }

    return Promise.reject(new Error(`fakeKelpie: no answer for ${method} ${url}`))
  }

  return { fetch: answer, calls }
}
