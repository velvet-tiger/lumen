import { z } from 'zod'

import { createSecretCipher } from '../crypto/secretCipher.ts'
import type { Database } from '../db/connection.ts'
import { createKelpieContactsCache, createKelpieProvider } from '../externalRefs/kelpieProvider.ts'
import { createExternalRefProviderRegistry } from '../externalRefs/provider.ts'
import type { ExternalRefProvider } from '../externalRefs/provider.ts'
import type { KelpieClient } from '../kelpie/kelpieClient.ts'
import { createSearchBudget } from '../externalRefs/searchBudget.ts'
import type { SearchBudget } from '../externalRefs/searchBudget.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { createExternalRefService } from '../services/externalRefs.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import { createKelpieConnectionService } from '../services/kelpieConnections.ts'
import { createKelpieMemberService, createKelpieMembersCache } from '../services/kelpieMembers.ts'
import type { KelpieMemberService } from '../services/kelpieMembers.ts'
import type { KelpieConnectionService } from '../services/kelpieConnections.ts'
import type { RecordService } from '../services/records.ts'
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
  getRecord: () => Promise.reject(new Error('refusingKelpieClient: a test read a Kelpie record without passing a client for it')),
  getStage: () => Promise.reject(new Error('refusingKelpieClient: a test read a Kelpie stage without passing a client for it')),
  search: () => Promise.reject(new Error('refusingKelpieClient: a test searched Kelpie without passing a client for it')),
  contacts: () => Promise.reject(new Error('refusingKelpieClient: a test listed Kelpie contacts without passing a client for it')),
  members: () => Promise.reject(new Error('refusingKelpieClient: a test listed Kelpie members without passing a client for it')),
  listWebhooks: () => Promise.reject(new Error('refusingKelpieClient: a test listed Kelpie webhooks without passing a client for it')),
  createWebhook: () => Promise.reject(new Error('refusingKelpieClient: a test registered a Kelpie webhook without passing a client for it')),
  getWebhook: () => Promise.reject(new Error('refusingKelpieClient: a test read a Kelpie webhook without passing a client for it')),
  deleteWebhook: () => Promise.reject(new Error('refusingKelpieClient: a test deleted a Kelpie webhook without passing a client for it')),
}

/** Lumen's public origin in tests. Kelpie webhooks registered in tests point under it. */
export const TEST_PUBLIC_ORIGIN = 'http://lumen.test'

/** The signing secret a fake Kelpie gives each webhook it registers. A test value, not a secret. */
export const FAKE_WEBHOOK_SECRET = 'whsec_fake_test_secret_0001'

/** A search budget no test reaches, for tests that are not about the budget. */
export function generousSearchBudget(): SearchBudget {
  return createSearchBudget({ perWindow: 1_000_000, perCallerPerWindow: 1_000_000, now: () => Date.now() })
}

/** The connection service over a test database, sealing with the test key and checking with `client`. */
export function testKelpieService(db: Database, client: KelpieClient = refusingKelpieClient): KelpieConnectionService {
  return createKelpieConnectionService({
    db,
    cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
    client,
    logger: silentLogger,
    now: () => new Date(),
    publicOrigin: TEST_PUBLIC_ORIGIN,
  })
}

/**
 * The Kelpie member service over a test database, listing members through
 * `client` and opening keys with the test key. `now` is the members cache's
 * clock, in milliseconds, so a test can move it past its minute.
 */
export function testKelpieMemberService(
  db: Database,
  registry: RecordTypeRegistry,
  client: KelpieClient = refusingKelpieClient,
  now: () => number = () => Date.now(),
): KelpieMemberService {
  return createKelpieMemberService({
    db,
    registry,
    cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY),
    client,
    logger: silentLogger,
    membersCache: createKelpieMembersCache(now),
  })
}

/**
 * The external reference service over a test database, with the Kelpie
 * provider reading through `client` and opening keys with the test key.
 * `now` is the service's clock, and `searchBudget` limits Kelpie searches.
 */
export function testExternalRefService(
  db: Database,
  registry: RecordTypeRegistry,
  records: Pick<RecordService, 'get'>,
  client: KelpieClient = refusingKelpieClient,
  now: () => Date = () => new Date(),
  searchBudget: SearchBudget = generousSearchBudget(),
  /** Whether the instance has Kelpie, and its own providers. */
  providers: { readonly kelpie: boolean; readonly own: readonly ExternalRefProvider[] } = { kelpie: true, own: [] },
): ExternalRefService {
  // The contacts cache runs on the service's clock, so a test that moves time on also moves the cache past its minute.
  const contactsCache = createKelpieContactsCache(() => now().getTime())
  const provider = createKelpieProvider({ db, cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY), client, logger: silentLogger, searchBudget, contactsCache })

  return createExternalRefService({ db, registry, providers: createExternalRefProviderRegistry([...(providers.kelpie ? [provider] : []), ...providers.own]), records, logger: silentLogger, now })
}

/** What a fake Kelpie answers. Each part answers 200 unless a test changes it. */
export interface FakeKelpieOptions {
  /** The workspace `workspace_get` reports. Defaults to FAKE_KELPIE_WORKSPACE. */
  readonly workspace?: { readonly id: string; readonly name: string }
  /** The text `workspace_get` returns, when a test needs a body other than the workspace. Overrides `workspace`. */
  readonly workspaceText?: string
  readonly mcpStatus?: number
  readonly membersStatus?: number
  /** The members `GET /v1/workspaces/:id/members` lists, as Kelpie sends each. Defaults to none. */
  readonly members?: readonly unknown[]
  /** The members list's `next_cursor`. Defaults to null, as Kelpie answered live. */
  readonly membersNextCursor?: string
  readonly companiesStatus?: number
  /** The status `GET /v1/pipeline_stages`, the connection check's list, answers. */
  readonly stagesStatus?: number
  /**
   * The stages `GET /v1/pipeline_stages/:id` finds, by id, as Kelpie's body
   * for each. A stage not here answers 404.
   */
  readonly stages?: Readonly<Record<string, unknown>>
  /** Answers every stage read with this status and an error body, whatever `stages` holds. */
  readonly stageStatus?: number
  /**
   * The records `GET /v1/<collection>/:id` finds, by `<collection>/<id>`, as
   * Kelpie's body for each. A record not here answers 404.
   */
  readonly records?: Readonly<Record<string, unknown>>
  /** Answers every record read with this status and an error body, whatever `records` holds. */
  readonly recordStatus?: number
  /**
   * The items `GET /v1/search` finds, by Kelpie search type (`company`,
   * `deal` and so on), whatever the query. A type asked for and not here
   * answers an empty group.
   */
  readonly searchItems?: Readonly<Record<string, readonly unknown[]>>
  /** The whole search answer, when a test needs one Kelpie would not send. Overrides `searchItems`. */
  readonly searchBody?: unknown
  /** Answers every search with this status and an error body. */
  readonly searchStatus?: number
  /** The people `GET /v1/people` lists, whatever the company, as Kelpie sends each. Cut to the `limit` asked for. */
  readonly people?: readonly unknown[]
  /** The positions `GET /v1/positions` lists, whatever the company, as Kelpie sends each. Cut to the `limit` asked for. */
  readonly positions?: readonly unknown[]
  /** Answers every people and positions list with this status and an error body. */
  readonly contactsStatus?: number
  /** The webhooks Kelpie holds at the start. A registration adds one, and a delete removes it. Defaults to none. */
  readonly webhooks?: readonly { readonly id: string; readonly url: string }[]
  /** Answers every webhook list with this status and an error body. */
  readonly webhooksStatus?: number
  /** Answers every webhook registration with this status and an error body. */
  readonly createWebhookStatus?: number
  /** Answers every read of one webhook with this status and an error body. */
  readonly getWebhookStatus?: number
  /** Answers every webhook delete with this status and an error body. */
  readonly deleteWebhookStatus?: number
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
  /** The webhooks the fake holds now, with the body each registration sent. */
  readonly webhooks: readonly FakeWebhook[]
}

/** A webhook a fake Kelpie holds. */
export interface FakeWebhook {
  readonly id: string
  readonly url: string
  readonly events: readonly string[]
}

const RECORD_PATH = /^\/v1\/(companies|deals|opportunities|partnerships)\/([^/]+)$/u
const STAGE_PATH = /^\/v1\/pipeline_stages\/([^/]+)$/u
const WEBHOOK_PATH = /^\/v1\/webhooks\/([^/]+)$/u

/**
 * A stand-in for Kelpie Cloud's four checked endpoints, its record and stage
 * reads (VEL-560), its search, and the people and positions lists behind a contacts read (VEL-559).
 * Any other request rejects, so a call that strays off its path fails the test.
 */
export function fakeKelpie(options: FakeKelpieOptions = {}): FakeKelpie {
  const calls: KelpieCall[] = []
  const webhooks: FakeWebhook[] = (options.webhooks ?? []).map((webhook) => ({ ...webhook, events: [] }))
  let registered = 0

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
      return Promise.resolve(Response.json({ data: options.members ?? [], next_cursor: options.membersNextCursor ?? null }, { status: options.membersStatus ?? 200 }))
    }

    if (pathname === '/v1/search') {
      return Promise.resolve(searchAnswer(options, new URL(url).searchParams))
    }

    if (pathname === '/v1/people' || pathname === '/v1/positions') {
      return Promise.resolve(listAnswer(options, pathname === '/v1/people' ? options.people : options.positions, new URL(url).searchParams))
    }

    if (pathname === '/v1/webhooks' && method === 'GET') {
      return Promise.resolve(
        options.webhooksStatus === undefined ? Response.json({ data: webhooks.map((webhook) => ({ id: webhook.id, url: webhook.url })), next_cursor: null }) : errorAnswer(options.webhooksStatus),
      )
    }

    if (pathname === '/v1/webhooks' && method === 'POST') {
      if (options.createWebhookStatus !== undefined) {
        return Promise.resolve(errorAnswer(options.createWebhookStatus))
      }

      const body = webhookBodySchema.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
      registered += 1
      const webhook = { id: `whk_fake_${registered}`, url: body.url, events: body.events }
      webhooks.push(webhook)

      return Promise.resolve(Response.json({ id: webhook.id, url: webhook.url, events: webhook.events, status: 'active', secret: FAKE_WEBHOOK_SECRET }, { status: 201 }))
    }

    const webhookPath = WEBHOOK_PATH.exec(pathname)

    if (webhookPath !== null && method === 'GET') {
      if (options.getWebhookStatus !== undefined) {
        return Promise.resolve(errorAnswer(options.getWebhookStatus))
      }

      const held = webhooks.find((webhook) => webhook.id === decodeURIComponent(webhookPath[1] ?? ''))

      return Promise.resolve(held === undefined ? errorAnswer(404) : Response.json({ id: held.id, url: held.url, events: held.events, status: 'active' }))
    }

    if (webhookPath !== null && method === 'DELETE') {
      if (options.deleteWebhookStatus !== undefined) {
        return Promise.resolve(errorAnswer(options.deleteWebhookStatus))
      }

      const at = webhooks.findIndex((webhook) => webhook.id === decodeURIComponent(webhookPath[1] ?? ''))

      if (at === -1) {
        return Promise.resolve(errorAnswer(404))
      }

      webhooks.splice(at, 1)

      return Promise.resolve(new Response(null, { status: 204 }))
    }

    if (pathname === '/v1/companies') {
      return Promise.resolve(Response.json({ data: [] }, { status: options.companiesStatus ?? 200 }))
    }

    if (pathname === '/v1/pipeline_stages') {
      return Promise.resolve(Response.json({ data: [] }, { status: options.stagesStatus ?? 200 }))
    }

    const stagePath = STAGE_PATH.exec(pathname)

    if (stagePath !== null) {
      return Promise.resolve(stageAnswer(options, decodeURIComponent(stagePath[1] ?? '')))
    }

    const recordPath = RECORD_PATH.exec(pathname)

    if (recordPath !== null) {
      return Promise.resolve(recordAnswer(options, `${recordPath[1] ?? ''}/${decodeURIComponent(recordPath[2] ?? '')}`))
    }

    return Promise.reject(new Error(`fakeKelpie: no answer for ${method} ${url}`))
  }

  return { fetch: answer, calls, webhooks }
}

const webhookBodySchema = z.object({ url: z.string(), events: z.array(z.string()) }).strict()

function errorAnswer(status: number): Response {
  return Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status })
}

function searchAnswer(options: FakeKelpieOptions, params: URLSearchParams): Response {
  if (options.searchStatus !== undefined) {
    return Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status: options.searchStatus })
  }

  if (options.searchBody !== undefined) {
    return Response.json(options.searchBody)
  }

  const limit = Number(params.get('limit') ?? '20')
  const groups = params.getAll('type').map((type) => {
    const items = options.searchItems?.[type] ?? []
    return { type, total: items.length, items: items.slice(0, limit) }
  })

  return Response.json({ query: params.get('q'), limit, total: groups.reduce((sum, group) => sum + group.total, 0), groups })
}

/** One list page: the items cut to `limit`, and a cursor when more remain, as Kelpie's lists answer. */
function listAnswer(options: FakeKelpieOptions, items: readonly unknown[] | undefined, params: URLSearchParams): Response {
  if (options.contactsStatus !== undefined) {
    return Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status: options.contactsStatus })
  }

  const limit = Number(params.get('limit') ?? '20')
  const all = items ?? []

  return Response.json({ data: all.slice(0, limit), next_cursor: all.length > limit ? 'fake-next-page' : null })
}

function stageAnswer(options: FakeKelpieOptions, id: string): Response {
  if (options.stageStatus !== undefined) {
    return Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status: options.stageStatus })
  }

  const body = options.stages?.[id]

  return body === undefined ? Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 }) : Response.json(body)
}

function recordAnswer(options: FakeKelpieOptions, key: string): Response {
  if (options.recordStatus !== undefined) {
    return Response.json({ error: { code: 'fake', message: 'Fake Kelpie error' } }, { status: options.recordStatus })
  }

  const body = options.records?.[key]

  return body === undefined ? Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 }) : Response.json(body)
}
