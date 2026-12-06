import { z } from 'zod'

/**
 * Checks a Kelpie Cloud workspace key (VEL-556, plan §8, docs/architecture/kelpie-api.md).
 *
 * The check reads only. It calls `workspace_get` over MCP to learn which
 * Kelpie workspace the key reaches. Then it lists members, companies and
 * pipeline stages once each. Those answer 403 when the key lacks
 * `members:read`, `read:objects` or `pipeline_stages:read`. Kelpie's
 * `read:objects` does not include `pipeline_stages:read` (VEL-560).
 * `webhooks:write` is not checked here, because checking it would write. The
 * connection service checks it when it registers Lumen's webhook (VEL-562).
 *
 * The key goes only to the origin the owner saved. Redirects are not followed,
 * so the key never reaches a second host. Every failure becomes a value, so the
 * caller can save it as the connection's last error. Nothing here logs the key.
 *
 * It also reads one record by id, for an external reference's snapshot
 * (VEL-557), and searches one collection, for the picker (VEL-558), under
 * the same rules. It also lists the people at a company, with the titles they
 * hold there, for a Vendor's contacts (VEL-559). It also reads one pipeline
 * stage by id, for a reference's stage (VEL-560). It also lists the members
 * of the key's Kelpie workspace, to match them to Lumen Persons (VEL-561).
 *
 * It also lists, registers and deletes webhooks (VEL-562, ADR-0028), under
 * the same rules. Registering is the one write Lumen makes in Kelpie. Its
 * answer holds the webhook's signing secret, once. The client hands it to the
 * caller, which seals it, and never logs it.
 */

/**
 * Why a check failed, by code. The service stores the code and shows the message
 * from `KELPIE_FAILURE_MESSAGES`. `not_checked` is a saved key that no check has run on yet.
 * `key_unreadable` is a saved key that will not open with this server's encryption key.
 */
export const KELPIE_FAILURES = [
  'not_checked',
  'key_unreadable',
  'key_refused',
  'missing_scope',
  'workspace_not_found',
  'rate_limited',
  'kelpie_error',
  'redirected',
  'timed_out',
  'unreachable',
  'unexpected_answer',
  'too_many_members',
  'webhook_refused',
] as const

export type KelpieFailure = (typeof KELPIE_FAILURES)[number]

export const KELPIE_FAILURE_MESSAGES: Record<KelpieFailure, string> = {
  not_checked: 'Lumen has not checked this key yet.',
  key_unreadable: 'The saved key cannot be opened. Connect again with the key.',
  key_refused: 'Kelpie refused the key. Check that it is a workspace key and has not been revoked.',
  missing_scope: 'The key lacks a scope Lumen needs. It needs members:read, read:objects and pipeline_stages:read, and webhooks:write to keep references fresh.',
  workspace_not_found: 'Kelpie did not find the workspace the key belongs to.',
  rate_limited: 'Kelpie is limiting this key. Test again in a minute.',
  kelpie_error: 'Kelpie answered with a server error. Test again later.',
  redirected: 'Kelpie redirected the request. Lumen does not follow redirects, so check the address.',
  timed_out: 'Kelpie did not answer in time.',
  unreachable: 'Kelpie could not be reached at that address.',
  unexpected_answer: 'Kelpie answered in a way Lumen does not recognise.',
  too_many_members: 'The Kelpie workspace has more members than Lumen reads in one page, so Lumen cannot match them all.',
  webhook_refused: 'Kelpie refused to register Lumen’s webhook. The Kelpie workspace may already have as many webhooks as it allows.',
}

export interface KelpieWorkspace {
  readonly id: string
  readonly name: string
}

export type KelpieCheck = { readonly kind: 'working'; readonly workspace: KelpieWorkspace } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/**
 * The Kelpie collections Lumen reads one record from (VEL-557). Each is a REST
 * path, `GET /v1/<collection>/:id`, and a path in Kelpie's web app,
 * `/<collection>/:id` (Source: Kelpie's routes and `KelpieApp.tsx`, not seen live).
 */
export const KELPIE_COLLECTIONS = ['companies', 'deals', 'opportunities', 'partnerships'] as const

export type KelpieCollection = (typeof KELPIE_COLLECTIONS)[number]

/** The part of a Kelpie record Lumen keeps. Kelpie sends more; nothing else is read. */
export interface KelpieRecord {
  readonly id: string
  readonly name: string
  /** Null when Kelpie sends none, or an empty one. */
  readonly summary: string | null
  /** The pipeline stage the item is in. Null for a company, or when Kelpie sends none. */
  readonly stageId: string | null
}

/** What reading one Kelpie record found. A 404 is `not_found`; every other failure is a code. */
export type KelpieRecordRead =
  | { readonly kind: 'found'; readonly record: KelpieRecord }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** A pipeline stage, as Lumen reads it. Only the label is kept. */
export interface KelpieStage {
  readonly id: string
  readonly label: string
}

/** What reading one pipeline stage found. Every failure is a code, a 404 included: a stage the item names should exist. */
export type KelpieStageRead = { readonly kind: 'found'; readonly stage: KelpieStage } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/**
 * The name Kelpie's search uses for each collection, in `GET /v1/search?type=`
 * and in each answer group's `type` (Source: Kelpie's `SEARCH_COLLECTIONS` in
 * `packages/schemas/src/values.ts`, not seen live).
 */
const KELPIE_SEARCH_TYPES: Readonly<Record<KelpieCollection, string>> = {
  companies: 'company',
  deals: 'deal',
  opportunities: 'opportunity',
  partnerships: 'partnership',
}

/** The most results Kelpie gives one search group (its `readPageSize`). */
export const KELPIE_SEARCH_LIMIT_MAX = 200

/** One search result, as Kelpie sends it. Nothing is checked or cleaned here: the id may be empty, and a missing title is empty. */
export interface KelpieSearchItem {
  readonly id: string
  readonly title: string
  /** For a company, its domain. Null when Kelpie sends none. */
  readonly subtitle: string | null
  /** A piece of the item's summary. Null when Kelpie sends none. */
  readonly snippet: string | null
}

/** What a search found. Every failure is a code. */
export type KelpieSearch = { readonly kind: 'found'; readonly items: readonly KelpieSearchItem[] } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** The most people, and the most positions, one contacts read asks Kelpie for: one page of each. */
export const KELPIE_CONTACTS_PAGE_SIZE = 200

/** A person Kelpie holds at a company, with the titles they hold there. Only the fields Lumen shows. */
export interface KelpieContact {
  readonly personId: string
  /** Empty when Kelpie sends none. The provider drops a contact who is left with no name. */
  readonly name: string
  /** Null when Kelpie sends none. */
  readonly email: string | null
  /** Each title the person holds at the company. Empty when Kelpie records none. */
  readonly titles: readonly string[]
}

/** What reading the contacts at a company found. `truncated` is true when Kelpie holds more than one page of people or positions. */
export type KelpieContactsRead =
  | { readonly kind: 'found'; readonly contacts: readonly KelpieContact[]; readonly truncated: boolean }
  | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** A member of a Kelpie workspace: a Kelpie user, with their sign-in address. Only the fields Lumen matches and shows. */
export interface KelpieMember {
  /** The member id (`mem_…`). Kelpie's `owner_id` on deals and other items holds this id. */
  readonly id: string
  /** Empty when Kelpie sends none. */
  readonly name: string
  /** Null when Kelpie sends none. */
  readonly email: string | null
  /** Null when Kelpie sends none. */
  readonly role: string | null
}

/** What listing a Kelpie workspace's members found. Every failure is a code, more than one page included. */
export type KelpieMembersRead = { readonly kind: 'found'; readonly members: readonly KelpieMember[] } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** The events Lumen's webhook asks for: a change to any record. `form.submitted` is not needed. */
export const KELPIE_WEBHOOK_EVENTS = ['record.created', 'record.updated', 'record.deleted'] as const

export type KelpieWebhookEvent = (typeof KELPIE_WEBHOOK_EVENTS)[number]

/** A webhook registered in a Kelpie workspace. Only the fields Lumen reads. */
export interface KelpieWebhook {
  readonly id: string
  readonly url: string
}

/** What listing a Kelpie workspace's webhooks found. Every failure is a code. */
export type KelpieWebhooksRead = { readonly kind: 'found'; readonly webhooks: readonly KelpieWebhook[] } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** A webhook Kelpie just registered, with the signing secret it gives out once. */
export interface KelpieCreatedWebhook {
  readonly id: string
  readonly secret: string
}

/** What registering a webhook came to. Every failure is a code. */
export type KelpieWebhookCreate = { readonly kind: 'created'; readonly webhook: KelpieCreatedWebhook } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** What reading one webhook found. A webhook Kelpie does not have is `not_found`. */
export type KelpieWebhookRead = { readonly kind: 'found'; readonly webhook: KelpieWebhook } | { readonly kind: 'not_found' } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** What deleting a webhook came to. A webhook Kelpie does not have is `not_found`, which leaves the same end state. */
export type KelpieWebhookDelete = { readonly kind: 'deleted' } | { readonly kind: 'not_found' } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

/** The most webhooks one list page asks for: Kelpie's `?limit=` ceiling. Kelpie allows 20 per workspace. */
export const KELPIE_WEBHOOKS_PAGE_SIZE = 200

/** The most pages a webhook list reads. More is an answer Lumen does not expect. */
const KELPIE_WEBHOOK_PAGES_MAX = 5

export interface KelpieClient {
  /** Checks `apiKey` against the Kelpie origin. Returns a value for every answer, including a network fault. */
  check(origin: string, apiKey: string): Promise<KelpieCheck>
  /**
   * Reads one record, `GET /v1/<collection>/:id`, with the same rules as a
   * check: one origin, no redirects, a timeout. The answer must name the id
   * asked for, or it is an unexpected answer. Returns a value for every answer.
   */
  getRecord(origin: string, apiKey: string, collection: KelpieCollection, id: string): Promise<KelpieRecordRead>
  /**
   * Reads one pipeline stage, `GET /v1/pipeline_stages/:id`, with the same
   * rules as a record read. The answer must name the id asked for. Needs
   * `pipeline_stages:read`. Returns a value for every answer.
   */
  getStage(origin: string, apiKey: string, id: string): Promise<KelpieStageRead>
  /**
   * Searches one collection, `GET /v1/search?q=&type=&limit=`, with the same
   * rules as a check. `query` is sent as given, so the caller trims it.
   * At most `limit` items, from 1 to KELPIE_SEARCH_LIMIT_MAX. Returns a
   * value for every answer.
   */
  search(origin: string, apiKey: string, collection: KelpieCollection, query: string, limit: number): Promise<KelpieSearch>
  /**
   * Lists the people at one company, with the titles they hold there. Reads
   * `GET /v1/people` and `GET /v1/positions`, each filtered by `company_id`,
   * one page of each, with the same rules as a check. Returns a value for
   * every answer.
   */
  contacts(origin: string, apiKey: string, companyId: string): Promise<KelpieContactsRead>
  /**
   * Lists the members of a Kelpie workspace, `GET /v1/workspaces/:id/members`,
   * with the same rules as a check. Kelpie answers the whole list in one page.
   * An answer that names a next page is `too_many_members`, so no member is
   * dropped without the caller knowing. Needs `members:read`. Returns a value
   * for every answer.
   */
  members(origin: string, apiKey: string, kelpieWorkspaceId: string): Promise<KelpieMembersRead>
  /**
   * Lists the key's Kelpie workspace's webhooks, `GET /v1/webhooks`, every
   * page, with the same rules as a check. Needs `webhooks:read`, which
   * `webhooks:write` implies. Returns a value for every answer.
   */
  listWebhooks(origin: string, apiKey: string): Promise<KelpieWebhooksRead>
  /**
   * Registers a webhook, `POST /v1/webhooks` with `{ url, events }`, with
   * the same rules as a check. The answer holds the signing secret, which
   * Kelpie gives out only here. Needs `webhooks:write`. Not idempotent: the
   * caller deletes any webhook at `url` first. Returns a value for every answer.
   */
  createWebhook(origin: string, apiKey: string, webhook: { readonly url: string; readonly events: readonly KelpieWebhookEvent[] }): Promise<KelpieWebhookCreate>
  /**
   * Reads one webhook, `GET /v1/webhooks/:id`, with the same rules as a check.
   * Kelpie answers the webhook itself, and 404 for one it does not have
   * (Source: `modules/webhooks/routes.ts`). Needs `webhooks:read`, which
   * `webhooks:write` implies. Returns a value for every answer.
   */
  getWebhook(origin: string, apiKey: string, id: string): Promise<KelpieWebhookRead>
  /** Deletes one webhook, `DELETE /v1/webhooks/:id`, with the same rules as a check. Needs `webhooks:write`. Returns a value for every answer. */
  deleteWebhook(origin: string, apiKey: string, id: string): Promise<KelpieWebhookDelete>
}

export interface KelpieClientOptions {
  readonly fetch: typeof fetch
  /** How long one request may take. Ten seconds in production. */
  readonly timeoutMs: number
}

/** How long one Kelpie request may take. A check is a button press, so it does not wait long. */
export const KELPIE_CHECK_TIMEOUT_MS = 10_000

/** The MCP revision Kelpie's `workspace_get` is verified on (VEL-555). */
const MCP_PROTOCOL_VERSION = '2026-07-28'

const mcpAnswerSchema = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  }),
})

const workspaceTextSchema = z.object({ id: z.string().min(1), name: z.string().min(1) })

// Kelpie's record answers carry many more fields. Only these are read, so an added field is not a failure.
const recordAnswerSchema = z.object({ id: z.string().min(1), name: z.string().min(1), summary: z.string().nullable().optional(), stage_id: z.string().nullable().optional() })

// A stage answer also carries its kind, slug, open flag and order. Only the label is shown.
const stageAnswerSchema = z.object({ id: z.string().min(1), label: z.string() })

/** The characters a stage or workspace id may hold before it goes into a path. Kelpie's ids are a prefix and a ULID. */
const STAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/u

// The same for a search answer: each group's type and items, and four fields of each item.
// Items are read leniently: an empty id or a missing title is one item the provider drops, not a failed search.
const searchAnswerSchema = z.object({
  groups: z.array(
    z.object({
      type: z.string(),
      items: z.array(
        z.object({ id: z.string(), title: z.string().nullable().optional(), subtitle: z.string().nullable().optional(), snippet: z.string().nullable().optional() }),
      ),
    }),
  ),
})

// A list answer is a page of items and a cursor. Each item is read on its own, so one bad item is dropped and not the page.
const listAnswerSchema = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullish() })

// Only the fields Lumen shows. A person's other fields, such as phone numbers and notes, are never read.
const personItemSchema = z.object({ id: z.string().min(1), name: z.string().nullish(), email: z.string().nullish() })

// Only the fields Lumen matches and shows. A member's `user_id` and `joined_at` are not read.
const memberItemSchema = z.object({ id: z.string().min(1), name: z.string().nullish(), email: z.string().nullish(), role: z.string().nullish() })

// Only the id and the address. A webhook's events, status and secret prefix are not read.
const webhookItemSchema = z.object({ id: z.string().min(1), url: z.string() })

// The one answer that holds the secret. Only the id and the secret are read.
const createdWebhookSchema = z.object({ id: z.string().min(1), secret: z.string().min(1) })

// A position links one person to the company, and holds the title they have there.
const positionItemSchema = z.object({ person_id: z.string().min(1), title: z.string().nullish() })

type Sent = { readonly kind: 'answered'; readonly response: Response } | { readonly kind: 'failed'; readonly failure: KelpieFailure }

type Found = { readonly kind: 'found'; readonly workspace: KelpieWorkspace } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

export function createKelpieClient(options: KelpieClientOptions): KelpieClient {
  return {
    async check(origin, apiKey) {
      const found = await workspaceOf(options, origin, apiKey)

      if (found.kind === 'failing') {
        return found
      }

      const workspacePath = `/v1/workspaces/${encodeURIComponent(found.workspace.id)}/members`
      const members = await send(options, `${origin}${workspacePath}`, bearerGet(apiKey))

      if (members.kind === 'failed') {
        return { kind: 'failing', failure: members.failure }
      }

      const membersFailure = await failureOfAnswer(members.response)

      if (membersFailure !== null) {
        return { kind: 'failing', failure: membersFailure }
      }

      const companies = await send(options, `${origin}/v1/companies?limit=1`, bearerGet(apiKey))

      if (companies.kind === 'failed') {
        return { kind: 'failing', failure: companies.failure }
      }

      const companiesFailure = await failureOfAnswer(companies.response)

      if (companiesFailure !== null) {
        return { kind: 'failing', failure: companiesFailure }
      }

      // A reference's stage needs `pipeline_stages:read`, which `read:objects` does not give (VEL-560).
      const stages = await send(options, `${origin}/v1/pipeline_stages?limit=1`, bearerGet(apiKey))

      if (stages.kind === 'failed') {
        return { kind: 'failing', failure: stages.failure }
      }

      const stagesFailure = await failureOfAnswer(stages.response)

      return stagesFailure === null ? { kind: 'working', workspace: found.workspace } : { kind: 'failing', failure: stagesFailure }
    },

    getRecord: (origin, apiKey, collection, id) => getRecord(options, { origin, apiKey, collection, id }),
    getStage: (origin, apiKey, id) => getStage(options, { origin, apiKey, id }),
    search: (origin, apiKey, collection, query, limit) => search(options, { origin, apiKey, collection, query, limit }),
    contacts: (origin, apiKey, companyId) => contacts(options, { origin, apiKey, companyId }),
    members: (origin, apiKey, kelpieWorkspaceId) => members(options, { origin, apiKey, kelpieWorkspaceId }),
    listWebhooks: (origin, apiKey) => listWebhooks(options, { origin, apiKey }),
    createWebhook: (origin, apiKey, webhook) => createWebhook(options, { origin, apiKey, ...webhook }),
    getWebhook: (origin, apiKey, id) => getWebhook(options, { origin, apiKey, id }),
    deleteWebhook: (origin, apiKey, id) => deleteWebhook(options, { origin, apiKey, id }),
  }
}

/** A 404 on the webhooks collection is not the workspace check's 404, so it is not reported as a missing workspace. */
function failureForWebhooksStatus(status: number): KelpieFailure | null {
  return status === 404 ? 'unexpected_answer' : failureForStatus(status)
}

async function listWebhooks(options: KelpieClientOptions, request: { readonly origin: string; readonly apiKey: string }): Promise<KelpieWebhooksRead> {
  const webhooks: KelpieWebhook[] = []
  let cursor: string | null = null

  for (let page = 0; page < KELPIE_WEBHOOK_PAGES_MAX; page += 1) {
    const query = new URLSearchParams({ limit: String(KELPIE_WEBHOOKS_PAGE_SIZE), ...(cursor === null ? {} : { cursor }) })
    const read = await webhooksPage(options, `${request.origin}/v1/webhooks?${query.toString()}`, request.apiKey)

    if (read.kind === 'failing') {
      return read
    }

    webhooks.push(...read.webhooks)

    if (read.next === null) {
      return { kind: 'found', webhooks }
    }

    cursor = read.next
  }

  // Kelpie allows 20 webhooks a workspace, one page. A list longer than this is not one Lumen understands.
  return { kind: 'failing', failure: 'unexpected_answer' }
}

async function webhooksPage(
  options: KelpieClientOptions,
  url: string,
  apiKey: string,
): Promise<{ readonly kind: 'found'; readonly webhooks: readonly KelpieWebhook[]; readonly next: string | null } | { readonly kind: 'failing'; readonly failure: KelpieFailure }> {
  const sent = await send(options, url, bearerGet(apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  const statusFailure = failureForWebhooksStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = listAnswerSchema.safeParse(body.value)

  if (!answer.success) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  // An item that does not read is dropped. It cannot be one Lumen made, because Lumen reads its own by address.
  const webhooks = answer.data.data.flatMap((item) => {
    const webhook = webhookItemSchema.safeParse(item)
    return webhook.success ? [{ id: webhook.data.id, url: webhook.data.url }] : []
  })

  return { kind: 'found', webhooks, next: typeof answer.data.next_cursor === 'string' ? answer.data.next_cursor : null }
}

async function createWebhook(
  options: KelpieClientOptions,
  request: { readonly origin: string; readonly apiKey: string; readonly url: string; readonly events: readonly KelpieWebhookEvent[] },
): Promise<KelpieWebhookCreate> {
  const sent = await send(options, `${request.origin}/v1/webhooks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${request.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
    // Kelpie's body is strict: an unknown field is refused, so only these two go.
    body: JSON.stringify({ url: request.url, events: request.events }),
  })

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  const statusFailure = failureForCreateStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = createdWebhookSchema.safeParse(body.value)

  return answer.success ? { kind: 'created', webhook: { id: answer.data.id, secret: answer.data.secret } } : { kind: 'failing', failure: 'unexpected_answer' }
}

/**
 * The failure for a registration's answer. Kelpie answers 409 for a workspace
 * at its webhook limit, and 422 for an address or event it will not take
 * (Documented and Source). Both are `webhook_refused`.
 */
function failureForCreateStatus(status: number): KelpieFailure | null {
  return status === 409 || status === 422 ? 'webhook_refused' : failureForWebhooksStatus(status)
}

async function getWebhook(options: KelpieClientOptions, request: { readonly origin: string; readonly apiKey: string; readonly id: string }): Promise<KelpieWebhookRead> {
  // The id came from Kelpie's own answer. One Lumen cannot put safely in a path is an answer it cannot use.
  if (!STAGE_ID_PATTERN.test(request.id)) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  const sent = await send(options, `${request.origin}/v1/webhooks/${encodeURIComponent(request.id)}`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  if (sent.response.status === 404) {
    await sent.response.body?.cancel()
    return { kind: 'not_found' }
  }

  const statusFailure = failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = webhookItemSchema.safeParse(body.value)

  // An answer about another webhook is not one Lumen can trust.
  if (!answer.success || answer.data.id !== request.id) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  return { kind: 'found', webhook: { id: answer.data.id, url: answer.data.url } }
}

async function deleteWebhook(options: KelpieClientOptions, request: { readonly origin: string; readonly apiKey: string; readonly id: string }): Promise<KelpieWebhookDelete> {
  // The id came from Kelpie's own answer. One Lumen cannot put safely in a path is an answer it cannot use.
  if (!STAGE_ID_PATTERN.test(request.id)) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  const sent = await send(options, `${request.origin}/v1/webhooks/${encodeURIComponent(request.id)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${request.apiKey}`, accept: 'application/json' },
  })

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  await sent.response.body?.cancel()

  if (sent.response.status === 404) {
    return { kind: 'not_found' }
  }

  const statusFailure = failureForStatus(sent.response.status)

  return statusFailure === null ? { kind: 'deleted' } : { kind: 'failing', failure: statusFailure }
}

async function members(
  options: KelpieClientOptions,
  request: { readonly origin: string; readonly apiKey: string; readonly kelpieWorkspaceId: string },
): Promise<KelpieMembersRead> {
  // The id came from Kelpie's own `workspace_get`. One Lumen cannot put safely in a path is an answer it cannot use.
  if (!STAGE_ID_PATTERN.test(request.kelpieWorkspaceId)) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  const sent = await send(options, `${request.origin}/v1/workspaces/${encodeURIComponent(request.kelpieWorkspaceId)}/members`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  // Here a 404 is the workspace itself, so `workspace_not_found` is the right code.
  const statusFailure = failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = listAnswerSchema.safeParse(body.value)

  if (!answer.success) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  // Kelpie's members list has had one page so far. A second page would leave members unmatched, so it fails loudly.
  if (typeof answer.data.next_cursor === 'string') {
    return { kind: 'failing', failure: 'too_many_members' }
  }

  return { kind: 'found', members: membersOf(answer.data.data) }
}

/** The members that read. An item that does not read is dropped, and a member listed twice is kept once. Pure. */
function membersOf(items: readonly unknown[]): readonly KelpieMember[] {
  const seen = new Set<string>()

  return items.flatMap((item) => {
    const member = memberItemSchema.safeParse(item)

    if (!member.success || seen.has(member.data.id)) {
      return []
    }

    seen.add(member.data.id)

    return [{ id: member.data.id, name: member.data.name ?? '', email: member.data.email ?? null, role: member.data.role ?? null }]
  })
}

type ListRead = { readonly kind: 'found'; readonly items: readonly unknown[]; readonly more: boolean } | { readonly kind: 'failing'; readonly failure: KelpieFailure }

async function contacts(options: KelpieClientOptions, request: { readonly origin: string; readonly apiKey: string; readonly companyId: string }): Promise<KelpieContactsRead> {
  const people = await listAtCompany(options, request, 'people')

  if (people.kind === 'failing') {
    return people
  }

  const positions = await listAtCompany(options, request, 'positions')

  if (positions.kind === 'failing') {
    return positions
  }

  return { kind: 'found', contacts: joinContacts(people.items, positions.items), truncated: people.more || positions.more }
}

/** One page of `people` or `positions` at the company, with each item still unread. */
async function listAtCompany(
  options: KelpieClientOptions,
  request: { readonly origin: string; readonly apiKey: string; readonly companyId: string },
  collection: 'people' | 'positions',
): Promise<ListRead> {
  const query = new URLSearchParams({ company_id: request.companyId, limit: String(KELPIE_CONTACTS_PAGE_SIZE) })
  const sent = await send(options, `${request.origin}/v1/${collection}?${query.toString()}`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  // A 404 on a collection is not the workspace check's 404, so it is not reported as a missing workspace.
  const statusFailure = sent.response.status === 404 ? 'unexpected_answer' : failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = listAnswerSchema.safeParse(body.value)

  if (!answer.success) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  return { kind: 'found', items: answer.data.data, more: typeof answer.data.next_cursor === 'string' }
}

/**
 * The people, each with the titles of their positions at the company. A
 * person with no position in the positions page has no titles. An item that
 * does not read is dropped, and a person listed twice is kept once. Pure.
 */
function joinContacts(people: readonly unknown[], positions: readonly unknown[]): readonly KelpieContact[] {
  const titles = new Map<string, string[]>()

  for (const item of positions) {
    const position = positionItemSchema.safeParse(item)

    if (position.success) {
      const held = titles.get(position.data.person_id) ?? []
      titles.set(position.data.person_id, position.data.title ? [...held, position.data.title] : held)
    }
  }

  const seen = new Set<string>()

  return people.flatMap((item) => {
    const person = personItemSchema.safeParse(item)

    if (!person.success || seen.has(person.data.id)) {
      return []
    }

    seen.add(person.data.id)

    return [{ personId: person.data.id, name: person.data.name ?? '', email: person.data.email ?? null, titles: titles.get(person.data.id) ?? [] }]
  })
}

async function search(
  options: KelpieClientOptions,
  request: { readonly origin: string; readonly apiKey: string; readonly collection: KelpieCollection; readonly query: string; readonly limit: number },
): Promise<KelpieSearch> {
  // The caller sets the limit in code, so a bad one is a bug, not an answer.
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > KELPIE_SEARCH_LIMIT_MAX) {
    throw new Error(`A Kelpie search limit must be a whole number from 1 to ${KELPIE_SEARCH_LIMIT_MAX}, not ${request.limit}`)
  }

  const type = KELPIE_SEARCH_TYPES[request.collection]
  const query = new URLSearchParams({ q: request.query, type, limit: String(request.limit) })
  const sent = await send(options, `${request.origin}/v1/search?${query.toString()}`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  const statusFailure = failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = searchAnswerSchema.safeParse(body.value)

  if (!answer.success) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  // Only the group asked for. Kelpie leaves out none it was asked for, but a missing one means nothing matched.
  const items = answer.data.groups.find((group) => group.type === type)?.items ?? []

  return {
    kind: 'found',
    items: items.slice(0, request.limit).map((item) => ({ id: item.id, title: item.title ?? '', subtitle: item.subtitle ?? null, snippet: item.snippet ?? null })),
  }
}

async function getRecord(
  options: KelpieClientOptions,
  request: { readonly origin: string; readonly apiKey: string; readonly collection: KelpieCollection; readonly id: string },
): Promise<KelpieRecordRead> {
  const sent = await send(options, `${request.origin}/v1/${request.collection}/${encodeURIComponent(request.id)}`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  // Here a 404 is about the record asked for, not the key's workspace.
  if (sent.response.status === 404) {
    await sent.response.body?.cancel()
    return { kind: 'not_found' }
  }

  const statusFailure = failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = recordAnswerSchema.safeParse(body.value)

  // An answer about another record would put the wrong name on the reference.
  if (!answer.success || answer.data.id !== request.id) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  const summary = answer.data.summary?.trim() ?? ''
  const stageId = answer.data.stage_id ?? null

  return {
    kind: 'found',
    record: { id: answer.data.id, name: answer.data.name, summary: summary === '' ? null : summary, stageId: stageId === '' ? null : stageId },
  }
}

async function getStage(options: KelpieClientOptions, request: { readonly origin: string; readonly apiKey: string; readonly id: string }): Promise<KelpieStageRead> {
  // The id came from Kelpie's own answer. One Lumen cannot put safely in a path is an answer it cannot use.
  if (!STAGE_ID_PATTERN.test(request.id)) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  const sent = await send(options, `${request.origin}/v1/pipeline_stages/${encodeURIComponent(request.id)}`, bearerGet(request.apiKey))

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  // A 404 here is the stage the item names, not the key's workspace. Kelpie sent an id it does not hold.
  const statusFailure = sent.response.status === 404 ? 'unexpected_answer' : failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const answer = stageAnswerSchema.safeParse(body.value)

  if (!answer.success || answer.data.id !== request.id) {
    return { kind: 'failing', failure: 'unexpected_answer' }
  }

  return { kind: 'found', stage: { id: answer.data.id, label: answer.data.label } }
}

function bearerGet(apiKey: string): RequestInit {
  return { method: 'GET', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } }
}

/** The Kelpie workspace the key belongs to, from MCP `workspace_get`. */
async function workspaceOf(options: KelpieClientOptions, origin: string, apiKey: string): Promise<Found> {
  const sent = await send(options, `${origin}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      'mcp-method': 'tools/call',
      'mcp-name': 'workspace_get',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'workspace_get', arguments: {}, _meta: { 'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION } },
    }),
  })

  if (sent.kind === 'failed') {
    return { kind: 'failing', failure: sent.failure }
  }

  const statusFailure = failureForStatus(sent.response.status)

  if (statusFailure !== null) {
    await sent.response.body?.cancel()
    return { kind: 'failing', failure: statusFailure }
  }

  const body = await readCappedJson(sent.response, ANSWER_MAX_BYTES)

  if (body.kind === 'failed') {
    return { kind: 'failing', failure: body.failure }
  }

  const workspace = workspaceFromMcp(body.value)

  return workspace === null ? { kind: 'failing', failure: 'unexpected_answer' } : { kind: 'found', workspace }
}

function workspaceFromMcp(body: unknown): KelpieWorkspace | null {
  const answer = mcpAnswerSchema.safeParse(body)

  if (!answer.success || answer.data.result.isError === true || answer.data.result.content.length !== 1) {
    return null
  }

  const text = answer.data.result.content[0]?.text ?? ''
  const parsed = parseJsonText(text)
  const workspace = workspaceTextSchema.safeParse(parsed)

  return workspace.success ? { id: workspace.data.id, name: workspace.data.name } : null
}

/** The failure for a REST answer, or null for a 2xx. Always cancels the body it does not read. */
async function failureOfAnswer(response: Response): Promise<KelpieFailure | null> {
  const failure = failureForStatus(response.status)
  await response.body?.cancel()

  return failure
}

function failureForStatus(status: number): KelpieFailure | null {
  if (status >= 200 && status < 300) {
    return null
  }

  switch (status) {
    case 401:
      return 'key_refused'
    case 403:
      return 'missing_scope'
    case 404:
      return 'workspace_not_found'
    case 429:
      return 'rate_limited'
    default:
      return status >= 500 ? 'kelpie_error' : 'unexpected_answer'
  }
}

/**
 * One request with a timeout and no redirects. A redirect is a failure, because
 * following it would send the key to another place.
 */
async function send(options: KelpieClientOptions, url: string, init: RequestInit): Promise<Sent> {
  let response: Response

  try {
    response = await options.fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs) })
  } catch (error: unknown) {
    return { kind: 'failed', failure: isTimeout(error) ? 'timed_out' : 'unreachable' }
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    return { kind: 'failed', failure: 'redirected' }
  }

  return { kind: 'answered', response }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

/**
 * The most bytes Lumen reads of one Kelpie answer: a record, a search, or
 * the MCP `workspace_get` answer. Each is far smaller. A longer answer is not one
 * Lumen can use.
 */
export const ANSWER_MAX_BYTES = 1_048_576

type BodyRead = { readonly kind: 'read'; readonly value: unknown } | { readonly kind: 'failed'; readonly failure: KelpieFailure }

/**
 * The body as JSON, reading at most `maxBytes`. Every outcome is a value:
 * a body over the cap or not JSON is `unexpected_answer`, a read cut off by
 * the request's timeout is `timed_out`, and a connection that breaks
 * mid-body is `unreachable`.
 */
async function readCappedJson(response: Response, maxBytes: number): Promise<BodyRead> {
  const text = await readCappedText(response, maxBytes)

  return text.kind === 'failed' ? text : { kind: 'read', value: text.value === null ? null : parseJsonText(text.value) }
}

async function readCappedText(response: Response, maxBytes: number): Promise<{ readonly kind: 'read'; readonly value: string | null } | { readonly kind: 'failed'; readonly failure: KelpieFailure }> {
  if (response.body === null) {
    return { kind: 'read', value: null }
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      total += chunk.value.byteLength

      if (total > maxBytes) {
        await reader.cancel()
        return { kind: 'failed', failure: 'unexpected_answer' }
      }

      chunks.push(chunk.value)
    }
  } catch (error: unknown) {
    // The request's timeout signal also ends a slow body. A network fault mid-body is a TypeError in undici.
    if (isTimeout(error)) {
      return { kind: 'failed', failure: 'timed_out' }
    }

    if (error instanceof TypeError) {
      return { kind: 'failed', failure: 'unreachable' }
    }

    throw error
  }

  return { kind: 'read', value: new TextDecoder().decode(Buffer.concat(chunks)) }
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    // Kelpie's text is expected to be JSON. A value that is not is an unexpected answer, reported as null.
    if (error instanceof SyntaxError) {
      return null
    }

    throw error
  }
}
