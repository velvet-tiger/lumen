import { z } from 'zod'

import type { LogFields, Logger } from '../logger.ts'
import { hasInvisibleCharacter, isStorableId } from '../records/textRules.ts'
import { webAddressSchema } from '../records/webAddress.ts'
import type { InstanceProviderMethods } from './instanceProvider.ts'
import { cleanMultiline, cleanName } from './kelpieProvider.ts'
import {
  EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS,
  EXTERNAL_REF_SOURCE_MAX_CHARACTERS,
  EXTERNAL_REF_STATUS_MAX_CHARACTERS,
  EXTERNAL_REF_SUMMARY_MAX_CHARACTERS,
  EXTERNAL_REF_URL_MAX_CHARACTERS,
  truncateText,
} from './provider.ts'
import type { ExternalAddress, ExternalFetchRequest, ExternalRefProvider, ExternalRefProviderDeclaration, ExternalSearchRequest } from './provider.ts'
import { createProviderSearchBudget } from './searchBudget.ts'
import type { SearchBudget } from './searchBudget.ts'

/**
 * The wrapper around every provider an instance writes (VEL-763). Its answers
 * are untrusted: they hold another system's text, and its code may be wrong.
 *
 * Every answer is parsed and built again field by field. Text is cleaned and
 * cut as Kelpie's is. An address must be http or https. An answer in the wrong
 * shape, a throw and an answer that takes too long all become `unavailable`
 * with a message of core's own, so none of them can fail a page.
 *
 * The log holds only what core controls: the provider, the method, a reason,
 * ids, and an error's class from a fixed list. An error's message and name
 * are the provider's, and could hold a query, a contact or an answer.
 */

/** How long a method may take. */
export const PROVIDER_TIMEOUT_MS = 10_000

/** The most contacts one read shows. */
export const PROVIDER_CONTACTS_MAX = 200

/** The most titles one contact keeps. */
export const PROVIDER_CONTACT_TITLES_MAX = 20

/** The most items of one search answer that are looked at. It leaves room for some that cannot be picked: a search asks for 10. */
export const PROVIDER_SEARCH_ITEMS_MAX = 100

const UNAVAILABLE_MESSAGE_MAX_CHARACTERS = 500
/** Enough to find the fault, and never a line per item of a long answer. */
const LOGGED_ISSUES_MAX = 5

type Unavailable = { readonly kind: 'unavailable'; readonly reason: string; readonly message: string }
type Method = 'fetch' | 'search' | 'contacts'

/** Text with half of a surrogate pair replaced, which Postgres would refuse. */
const outsideText = z.string().transform((text) => text.toWellFormed())

/** One line of text, cleaned and cut. Empty when nothing visible is left. */
const line = (max: number) => outsideText.transform((text) => truncateText(cleanName(text), max).trim())
const paragraph = (max: number) => outsideText.transform((text) => truncateText(cleanMultiline(text), max).trim())
const orNull = (text: string | null): string | null => (text === '' ? null : text)

const nameLine = line(EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)
const nameLineOrNull = nameLine.nullable().transform(orNull)
const paragraphOrNull = paragraph(EXTERNAL_REF_SUMMARY_MAX_CHARACTERS).nullable().transform(orNull)
const requiredName = nameLine.pipe(z.string().min(1))

/** Written as the URL parser reads it, so no hidden character is left in it. The parsed form can be longer. */
const webAddress = webAddressSchema(EXTERNAL_REF_URL_MAX_CHARACTERS)
  .transform((address) => new URL(address).href)
  .pipe(z.string().max(EXTERNAL_REF_URL_MAX_CHARACTERS))

/** An id is compared later, so it is never cleaned: one that would need it is refused. */
function isUsableId(id: string): boolean {
  return isStorableId(id) && !hasInvisibleCharacter(id) && id.trim() === id
}

const externalId = z.string().refine(isUsableId)

const unavailableSchema = z.object({
  kind: z.literal('unavailable'),
  reason: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/u),
  message: line(UNAVAILABLE_MESSAGE_MAX_CHARACTERS).pipe(z.string().min(1)),
})
const notFoundSchema = z.object({ kind: z.literal('not_found') })

const fetchSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    snapshot: z.object({
      displayName: requiredName,
      summary: paragraphOrNull,
      status: line(EXTERNAL_REF_STATUS_MAX_CHARACTERS).nullable().transform(orNull),
      url: webAddress,
      source: z.string().max(EXTERNAL_REF_SOURCE_MAX_CHARACTERS).refine(isUsableId).nullable(),
    }),
  }),
  notFoundSchema,
  unavailableSchema,
])

/** Drops what is over the limit before any of it is parsed, so a very long answer costs little. */
const firstOf = <Item extends z.ZodType>(max: number, item: Item) => z.preprocess((list) => (Array.isArray(list) ? list.slice(0, max) : list), z.array(item))

const searchSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    items: firstOf(PROVIDER_SEARCH_ITEMS_MAX, z.object({ externalId: z.string(), displayName: nameLine, description: nameLineOrNull, detail: paragraphOrNull })),
    createUrl: webAddress.nullable(),
  }),
  unavailableSchema,
])

/** Cuts a long list of contacts before any is parsed, and says it was cut. */
function cutContacts(answer: unknown): unknown {
  return typeof answer === 'object' && answer !== null && 'contacts' in answer && Array.isArray(answer.contacts) && answer.contacts.length > PROVIDER_CONTACTS_MAX
    ? { ...answer, contacts: answer.contacts.slice(0, PROVIDER_CONTACTS_MAX), truncated: true }
    : answer
}

const contactsAnswerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    contacts: z.array(
      z.object({
        externalId,
        name: requiredName,
        email: nameLineOrNull,
        titles: firstOf(PROVIDER_CONTACT_TITLES_MAX, nameLine).transform((titles) => [...new Set(titles.filter((title) => title !== ''))]),
        url: webAddress,
      }),
    ),
    truncated: z.boolean(),
  }),
  notFoundSchema,
  unavailableSchema,
])

const contactsSchema = z.preprocess(cutContacts, contactsAnswerSchema)

export interface GuardedProviderParts {
  readonly declaration: ExternalRefProviderDeclaration
  readonly methods: InstanceProviderMethods
  readonly logger: Logger
  /** `PROVIDER_TIMEOUT_MS` in the server. Tests pass a short one. */
  readonly timeoutMs?: number
  /** Counts this provider's searches. Left out: one with the server's limits. Tests pass a small one. */
  readonly searchBudget?: SearchBudget
}

class ProviderTimeoutError extends Error {
  override readonly name = 'ProviderTimeoutError'
}

/** Rejects with `ProviderTimeoutError` when `work` takes longer than `timeoutMs`. The work itself cannot be stopped. */
async function within<Value>(timeoutMs: number, work: Promise<Value>): Promise<Value> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ProviderTimeoutError(`No answer in ${timeoutMs} ms`)), timeoutMs)
  })

  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Classes an error is logged as. Any other is "Error": the provider chooses its name, so the name could hold anything. */
const KNOWN_ERRORS = [
  ['TypeError', TypeError],
  ['RangeError', RangeError],
  ['SyntaxError', SyntaxError],
  ['ReferenceError', ReferenceError],
  ['AggregateError', AggregateError],
  ['DOMException', DOMException],
  ['ZodError', z.ZodError],
] as const

/** What the log says of an error the provider threw. Only the timeout is core's own, so only its message is kept. */
function errorForLog(error: unknown): string {
  if (error instanceof ProviderTimeoutError) {
    return error.message
  }

  return KNOWN_ERRORS.find(([, known]) => error instanceof known)?.[0] ?? 'Error'
}

/** Where an answer is wrong, never what it holds. */
function issuePaths(error: z.ZodError): string {
  return error.issues
    .slice(0, LOGGED_ISSUES_MAX)
    .map((issue) => `${issue.path.join('.') || 'answer'}: ${issue.code}`)
    .join('; ')
}

/** Wraps a provider an instance wrote. The answer is safe to store and show. */
export function createGuardedProvider({ declaration, methods, logger, timeoutMs = PROVIDER_TIMEOUT_MS, searchBudget = createProviderSearchBudget() }: GuardedProviderParts): ExternalRefProvider {
  const { displayName, name, objectTypes } = declaration
  const failed = (method: Method | 'parseAddress', reason: string, detail: string, ids: LogFields = {}): void =>
    logger.warn('external refs: provider failed', { provider: name, method, reason, error: detail, ...ids })

  /** One call of a method: `unavailable` for whatever goes wrong. */
  const ask = async <Schema extends z.ZodType>(method: Method, schema: Schema, ids: LogFields, call: () => Promise<unknown>): Promise<z.output<Schema> | Unavailable> => {
    try {
      const parsed = schema.safeParse(await within(timeoutMs, call()))

      if (parsed.success) {
        return parsed.data
      }

      failed(method, 'unexpected_answer', issuePaths(parsed.error), ids)
      return { kind: 'unavailable', reason: 'unexpected_answer', message: `${displayName} sent an answer Lumen cannot use.` }
    } catch (error: unknown) {
      // The provider is the instance's code, so it can throw anything. None of it may reach the page as a 500.
      const reason = error instanceof ProviderTimeoutError ? 'timed_out' : 'provider_error'
      failed(method, reason, errorForLog(error), ids)

      return { kind: 'unavailable', reason, message: reason === 'timed_out' ? `${displayName} did not answer in time.` : `Lumen could not read from ${displayName}.` }
    }
  }

  const addressSchema = z.object({
    objectType: z.string().refine((objectType) => objectTypes.some((declared) => declared.name === objectType)).nullable(),
    externalId,
  })

  const readAddress = (input: string, onFailure: (reason: string, detail: string) => void): ExternalAddress | null => {
    try {
      const answered: unknown = methods.parseAddress(input)

      if (answered === null) {
        return null
      }

      // It must not be async. A rejection nobody handles would stop the process.
      if (answered instanceof Promise) {
        answered.catch(() => undefined)
      }

      const parsed = addressSchema.safeParse(answered)

      if (parsed.success) {
        return parsed.data
      }

      onFailure('unexpected_answer', issuePaths(parsed.error))
    } catch (error: unknown) {
      // As in `ask`: text the provider cannot read must be a refusal, not a 500.
      onFailure('provider_error', errorForLog(error))
    }

    return null
  }

  const addressFailed = (reason: string, detail: string): void => failed('parseAddress', reason, detail)

  /** True when picking the item would add it: a picked item is added by its id. */
  const canBePicked = (item: { readonly externalId: string; readonly displayName: string }, objectType: string, onFailure: typeof addressFailed): boolean => {
    if (item.displayName === '' || !isUsableId(item.externalId)) {
      return false
    }

    const address = readAddress(item.externalId, onFailure)

    return address !== null && address.externalId === item.externalId && (address.objectType === null || address.objectType === objectType)
  }

  const { search, contacts } = methods
  const searchItems = async (request: ExternalSearchRequest, call: NonNullable<typeof search>) => {
    const ids = { workspaceId: request.workspaceId, objectType: request.objectType }

    if (!searchBudget.take(request.workspaceId, request.callerKey)) {
      logger.info('external refs: search refused by the search budget', { provider: name, ...ids })
      return { kind: 'unavailable', reason: 'rate_limited', message: `${displayName} searches from this workspace are limited for now. Try again in a minute.` } as const
    }

    const found = await ask('search', searchSchema, ids, async () => call(request))

    if (found.kind !== 'found') {
      return found
    }

    const items = []
    let addressFailureLogged = false
    // One line a search: the same fault is likely in every item.
    const failedOnce: typeof addressFailed = (reason, detail) => {
      if (!addressFailureLogged) {
        addressFailureLogged = true
        addressFailed(reason, detail)
      }
    }

    for (const item of found.items) {
      if (items.length >= request.limit) {
        break
      }

      if (canBePicked(item, request.objectType, failedOnce)) {
        items.push(item)
      }
    }

    return { ...found, items }
  }

  const itemIds = ({ workspaceId, objectType, externalId: id }: ExternalFetchRequest): LogFields => ({ workspaceId, objectType, externalId: id })

  const fetchItem = async (request: ExternalFetchRequest) => {
    const ids = itemIds(request)
    const found = await ask('fetch', fetchSchema, ids, async () => methods.fetch(request))

    // The same id in another account is another item, so its snapshot must not replace the one held.
    if (found.kind === 'found' && request.expectedSource !== null && found.snapshot.source !== request.expectedSource) {
      failed('fetch', 'source_changed', 'The snapshot has another source', ids)
      return { kind: 'unavailable', reason: 'source_changed', message: `${displayName} now reaches another account, so Lumen cannot check this reference.` } as const
    }

    return found
  }

  return {
    ...declaration,
    parseAddress: (input) => readAddress(input, addressFailed),
    fetch: fetchItem,
    ...(search === undefined ? {} : { search: (request) => searchItems(request, (given) => search.call(methods, given)) }),
    ...(contacts === undefined
      ? {}
      : {
          contacts: (request) => ask('contacts', contactsSchema, itemIds(request), async () => contacts.call(methods, request)),
        }),
  }
}
