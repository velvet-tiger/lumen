import { z } from 'zod'

import type { LogFields, Logger } from '../logger.ts'
import { hasInvisibleCharacter, isStorableId } from '../records/textRules.ts'
import { webAddressSchema } from '../records/webAddress.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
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
import type { ExternalAddress, ExternalRefProvider, ExternalRefProviderDeclaration, ExternalSearchRequest } from './provider.ts'

/**
 * The wrapper around every provider an instance writes (VEL-763). Its answers
 * are untrusted: they hold another system's text, and its code may be wrong.
 *
 * Every answer is parsed and built again field by field. Text is cleaned and
 * cut as Kelpie's is. An address must be http or https. An answer in the wrong
 * shape, a throw and an answer that takes too long all become `unavailable`
 * with a message of core's own, so none of them can fail a page. The log says
 * which provider and item, and never holds a query or an answer's text.
 */

/** How long a method may take. */
export const PROVIDER_TIMEOUT_MS = 10_000

/** The most contacts one read shows. */
export const PROVIDER_CONTACTS_MAX = 200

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

const searchSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    items: z.array(z.object({ externalId: z.string(), displayName: nameLine, description: nameLineOrNull, detail: paragraphOrNull })),
    createUrl: webAddress.nullable(),
  }),
  unavailableSchema,
])

const contactsSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    contacts: z.array(
      z.object({
        externalId,
        name: requiredName,
        email: nameLineOrNull,
        titles: z.array(nameLine).transform((titles) => [...new Set(titles.filter((title) => title !== ''))]),
        url: webAddress,
      }),
    ),
    truncated: z.boolean(),
  }),
  notFoundSchema,
  unavailableSchema,
])

export interface GuardedProviderParts {
  readonly declaration: ExternalRefProviderDeclaration
  readonly methods: InstanceProviderMethods
  readonly logger: Logger
  /** `PROVIDER_TIMEOUT_MS` in the server. Tests pass a short one. */
  readonly timeoutMs?: number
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

/** Where an answer is wrong, never what it holds. */
function issuePaths(error: z.ZodError): string {
  return error.issues
    .slice(0, LOGGED_ISSUES_MAX)
    .map((issue) => `${issue.path.join('.') || 'answer'}: ${issue.code}`)
    .join('; ')
}

/** Wraps a provider an instance wrote. The answer is safe to store and show. */
export function createGuardedProvider({ declaration, methods, logger, timeoutMs = PROVIDER_TIMEOUT_MS }: GuardedProviderParts): ExternalRefProvider {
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
      failed(method, reason, safeErrorMessage(error), ids)

      return { kind: 'unavailable', reason, message: reason === 'timed_out' ? `${displayName} did not answer in time.` : `Lumen could not read from ${displayName}.` }
    }
  }

  const addressSchema = z.object({
    objectType: z.string().refine((objectType) => objectTypes.some((declared) => declared.name === objectType)).nullable(),
    externalId,
  })

  const parseAddress = (input: string): ExternalAddress | null => {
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

      failed('parseAddress', 'unexpected_answer', issuePaths(parsed.error))
    } catch (error: unknown) {
      // As in `ask`: text the provider cannot read must be a refusal, not a 500.
      failed('parseAddress', 'provider_error', safeErrorMessage(error))
    }

    return null
  }

  /** True when picking the item would add it: a picked item is added by its id. */
  const canBePicked = (item: { readonly externalId: string; readonly displayName: string }, objectType: string): boolean => {
    if (item.displayName === '' || !isUsableId(item.externalId)) {
      return false
    }

    const address = parseAddress(item.externalId)

    return address !== null && address.externalId === item.externalId && (address.objectType === null || address.objectType === objectType)
  }

  const { search, contacts } = methods
  const searchItems = async (request: ExternalSearchRequest, call: NonNullable<typeof search>) => {
    const found = await ask('search', searchSchema, { workspaceId: request.workspaceId, objectType: request.objectType }, async () => call(request))

    if (found.kind !== 'found') {
      return found
    }

    const items = []

    for (const item of found.items) {
      if (items.length >= request.limit) {
        break
      }

      if (canBePicked(item, request.objectType)) {
        items.push(item)
      }
    }

    return { ...found, items }
  }

  return {
    ...declaration,
    parseAddress,
    fetch: (request) =>
      ask('fetch', fetchSchema, { workspaceId: request.workspaceId, objectType: request.objectType, externalId: request.externalId }, async () => methods.fetch(request)),
    ...(search === undefined ? {} : { search: (request) => searchItems(request, (given) => search.call(methods, given)) }),
    ...(contacts === undefined
      ? {}
      : {
          contacts: async (request) => {
            const ids = { workspaceId: request.workspaceId, objectType: request.objectType, externalId: request.externalId }
            const found = await ask('contacts', contactsSchema, ids, async () => contacts.call(methods, request))

            return found.kind === 'found' && found.contacts.length > PROVIDER_CONTACTS_MAX
              ? { ...found, contacts: found.contacts.slice(0, PROVIDER_CONTACTS_MAX), truncated: true }
              : found
          },
        }),
  }
}
