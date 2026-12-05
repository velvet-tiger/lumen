import { eq } from 'drizzle-orm'

import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import type { DatabaseExecutor } from '../db/connection.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { KELPIE_FAILURE_MESSAGES } from '../kelpie/kelpieClient.ts'
import type { KelpieClient, KelpieCollection, KelpieSearchItem } from '../kelpie/kelpieClient.ts'
import type { SearchBudget } from '../kelpie/searchBudget.ts'
import type { Logger } from '../logger.ts'
import { stripHiddenCharacters, stripHiddenMultilineCharacters } from '../records/textRules.ts'
import {
  EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS,
  EXTERNAL_REF_ID_MAX_CHARACTERS,
  EXTERNAL_REF_SUMMARY_MAX_CHARACTERS,
  truncateText,
} from './provider.ts'
import type {
  ExternalAddress,
  ExternalFetchRequest,
  ExternalFetchResult,
  ExternalRefProvider,
  ExternalRefProviderDeclaration,
  ExternalSearchItem,
  ExternalSearchRequest,
  ExternalSearchResult,
} from './provider.ts'

/**
 * Kelpie, the CRM, as an external reference provider (VEL-557, plan §8,
 * ADR-0026). A Kelpie reference points at a company, deal, opportunity or
 * partnership in the Kelpie workspace the Lumen workspace is connected to
 * (VEL-556, ADR-0024).
 *
 * A fetch reads one record with the workspace's saved key. The key is opened
 * for the one request and goes nowhere else: not into an answer, a log line
 * or an error. Kelpie's own records carry no URL, so the link is built from
 * the connection's origin and the path Kelpie's web app uses for the
 * collection (Source: Kelpie's `KelpieApp.tsx`, not seen live).
 *
 * The reference's source is the Kelpie workspace the connection last
 * reached. When the connection reaches another Kelpie workspace now, a
 * refresh of an older reference answers `unavailable` rather than `not_found`.
 * A connection whose Kelpie workspace is not known, such as one whose key
 * was replaced and not yet checked, answers `unavailable` before the key is
 * sent anywhere. So every stored reference has a source, and the guard
 * always applies.
 *
 * Kelpie's name and summary are cleaned before they are kept: control,
 * format and other invisible characters are removed, so a NUL cannot fail
 * the write and a text-direction override cannot reach a page.
 *
 * A search (VEL-558) asks Kelpie's `GET /v1/search` for one collection with
 * the same connection and key. Its results are cleaned the same way and
 * never stored. Each Lumen workspace has a budget of searches a minute, and
 * each caller a share of it (`kelpie/searchBudget.ts`), checked before the
 * key is opened; over either, the search answers `rate_limited` without
 * calling Kelpie. Kelpie has no web
 * address that creates an item, so the create link opens the collection's
 * list, where Kelpie's Add button is (Source: Kelpie's web app routes, not
 * seen live).
 */

export const KELPIE_PROVIDER_NAME = 'kelpie'

/** Each object type and the Kelpie collection it reads from. */
const KELPIE_OBJECT_TYPES: readonly { readonly name: string; readonly displayName: string; readonly collection: KelpieCollection }[] = [
  { name: 'company', displayName: 'Company', collection: 'companies' },
  { name: 'deal', displayName: 'Deal', collection: 'deals' },
  { name: 'opportunity', displayName: 'Opportunity', collection: 'opportunities' },
  { name: 'partnership', displayName: 'Partnership', collection: 'partnerships' },
]

/** What the type registry checks declarations against. */
export const KELPIE_PROVIDER_DECLARATION: ExternalRefProviderDeclaration = {
  name: KELPIE_PROVIDER_NAME,
  displayName: 'Kelpie',
  objectTypes: KELPIE_OBJECT_TYPES.map((type) => ({ name: type.name, displayName: type.displayName })),
  searchable: true,
}

/**
 * The characters a Kelpie id may hold. Kelpie's ids are a prefix and a ULID,
 * such as `com_01J8ZQ3R9V6X`, but only the `com_` prefix is verified, so
 * prefixes are not checked. This only keeps the id safe to put in a path.
 */
const KELPIE_ID_PATTERN = new RegExp(`^[A-Za-z0-9_-]{1,${EXTERNAL_REF_ID_MAX_CHARACTERS}}$`, 'u')

/** Why a fetch could not use the connection, besides Kelpie's own failures. */
const SOURCE_CHANGED = 'source_changed'
const SOURCE_CHANGED_MESSAGE = 'The workspace’s Kelpie connection now reaches another Kelpie workspace, so Lumen cannot check this reference.'
const NOT_CHECKED = 'not_checked'
const NOT_CHECKED_MESSAGE = 'Lumen does not know which Kelpie workspace this connection reaches. An owner can test the connection in Settings, then try again.'
// The client's own message for `rate_limited` is written for a connection check.
const SEARCH_RATE_LIMITED_MESSAGE = 'Kelpie searches from this workspace are limited for now. Try again in a minute.'

export interface KelpieProviderDependencies {
  readonly db: DatabaseExecutor
  readonly cipher: SecretCipher
  readonly client: KelpieClient
  readonly logger: Logger
  /** Searches each Lumen workspace, and each caller in it, may make a minute. */
  readonly searchBudget: SearchBudget
}

/** The collection an object type reads from, or null for one Kelpie does not have. Pure. */
function collectionOf(objectType: string): KelpieCollection | null {
  return KELPIE_OBJECT_TYPES.find((type) => type.name === objectType)?.collection ?? null
}

/** The object type a collection in a Kelpie web address names, or null. Pure. */
function objectTypeOfCollection(collection: string): string | null {
  return KELPIE_OBJECT_TYPES.find((type) => type.collection === collection)?.name ?? null
}

/** True for text that can be a Kelpie id. Pure. */
export function isKelpieId(text: string): boolean {
  return KELPIE_ID_PATTERN.test(text)
}

/**
 * A pasted Kelpie id, or a Kelpie web address such as
 * `https://au.kelpiecrm.com/companies/com_01J8...`. A bare id does not say its
 * object type. The address's host is not checked: the fetch only ever goes
 * to the workspace's own connection. Pure.
 */
export function parseKelpieAddress(input: string): ExternalAddress | null {
  const text = input.trim()

  if (isKelpieId(text)) {
    return { objectType: null, externalId: text }
  }

  const url = URL.canParse(text) ? new URL(text) : null

  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    return null
  }

  const match = /^\/([a-z]+)\/([^/]+)\/?$/u.exec(url.pathname)
  const objectType = match?.[1] === undefined ? null : objectTypeOfCollection(match[1])
  const externalId = match?.[2] === undefined ? null : safeDecode(match[2])

  return objectType === null || externalId === null || !isKelpieId(externalId) ? null : { objectType, externalId }
}

/** A path segment decoded, or null when it is not valid percent-encoding. */
function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch (error: unknown) {
    // A malformed escape, such as `%E0%A4%A`, is a URIError: an address Lumen cannot read.
    if (error instanceof URIError) {
      return null
    }

    throw error
  }
}

/** The Kelpie provider, reading with each workspace's own connection. */
export function createKelpieProvider(dependencies: KelpieProviderDependencies): ExternalRefProvider {
  return {
    ...KELPIE_PROVIDER_DECLARATION,
    parseAddress: parseKelpieAddress,
    fetch: (request) => fetchKelpieRecord(dependencies, request),
    search: (request) => searchKelpie(dependencies, request),
  }
}

/** The collection an object type reads from. The service checks the object type against the registry, so only a bug finds none. */
function requireCollection(objectType: string): KelpieCollection {
  const collection = collectionOf(objectType)

  if (collection === null) {
    throw new Error(`Kelpie has no object type "${objectType}"`)
  }

  return collection
}

type Unusable = { readonly kind: 'not_connected' } | { readonly kind: 'unavailable'; readonly reason: string; readonly message: string }

/** A connection with a saved key and a known Kelpie workspace. The key is still sealed. */
interface UsableConnection {
  readonly kind: 'usable'
  readonly baseUrl: string
  readonly sealedKey: string
  /** The Kelpie workspace the connection last reached. */
  readonly source: string
}

/** The workspace's connection, when it has a saved key and Lumen knows which Kelpie workspace it reaches. Reads only. */
async function usableConnection(dependencies: KelpieProviderDependencies, workspaceId: string): Promise<UsableConnection | Unusable> {
  const [connection] = await dependencies.db
    .select({ baseUrl: kelpieConnection.baseUrl, sealedKey: kelpieConnection.sealedKey, kelpieWorkspaceId: kelpieConnection.kelpieWorkspaceId })
    .from(kelpieConnection)
    .where(eq(kelpieConnection.workspaceId, workspaceId))

  if (connection === undefined || connection.sealedKey === null) {
    return { kind: 'not_connected' }
  }

  if (connection.kelpieWorkspaceId === null) {
    return { kind: 'unavailable', reason: NOT_CHECKED, message: NOT_CHECKED_MESSAGE }
  }

  return { kind: 'usable', baseUrl: connection.baseUrl, sealedKey: connection.sealedKey, source: connection.kelpieWorkspaceId }
}

/** The connection's key, opened for one request, or why it will not open. */
function openKey(dependencies: KelpieProviderDependencies, connection: UsableConnection, workspaceId: string): { readonly kind: 'opened'; readonly apiKey: string } | Unusable {
  try {
    return { kind: 'opened', apiKey: dependencies.cipher.open(connection.sealedKey, workspaceId) }
  } catch (error: unknown) {
    // A saved key that will not open needs the owner to connect again. Anything else is a bug.
    if (error instanceof SecretOpenError) {
      return { kind: 'unavailable', reason: 'key_unreadable', message: KELPIE_FAILURE_MESSAGES.key_unreadable }
    }

    throw error
  }
}

async function fetchKelpieRecord(dependencies: KelpieProviderDependencies, request: ExternalFetchRequest): Promise<ExternalFetchResult> {
  const collection = requireCollection(request.objectType)

  if (!isKelpieId(request.externalId)) {
    return { kind: 'not_found' }
  }

  const connection = await usableConnection(dependencies, request.workspaceId)

  if (connection.kind !== 'usable') {
    return connection
  }

  const source = connection.source

  if (request.expectedSource !== null && source !== request.expectedSource) {
    return { kind: 'unavailable', reason: SOURCE_CHANGED, message: SOURCE_CHANGED_MESSAGE }
  }

  const key = openKey(dependencies, connection, request.workspaceId)

  if (key.kind !== 'opened') {
    return key
  }

  const read = await dependencies.client.getRecord(connection.baseUrl, key.apiKey, collection, request.externalId)

  dependencies.logger.info('kelpie: record read', { workspaceId: request.workspaceId, objectType: request.objectType, result: read.kind, failure: read.kind === 'failing' ? read.failure : null })

  switch (read.kind) {
    case 'not_found':
      return { kind: 'not_found' }
    case 'failing':
      return { kind: 'unavailable', reason: read.failure, message: KELPIE_FAILURE_MESSAGES[read.failure] }
    case 'found':
      return foundSnapshot(read.record, { baseUrl: connection.baseUrl, collection, source })
  }
}

/** Kelpie's record as a snapshot, with its text cleaned and cut to the stored limits. A name with nothing visible left is an answer Lumen cannot use. Pure. */
function foundSnapshot(
  record: { readonly id: string; readonly name: string; readonly summary: string | null },
  where: { readonly baseUrl: string; readonly collection: KelpieCollection; readonly source: string },
): ExternalFetchResult {
  const displayName = truncateText(cleanName(record.name), EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)
  const summary = record.summary === null ? '' : truncateText(cleanMultiline(record.summary), EXTERNAL_REF_SUMMARY_MAX_CHARACTERS)

  if (displayName === '') {
    return { kind: 'unavailable', reason: 'unexpected_answer', message: KELPIE_FAILURE_MESSAGES.unexpected_answer }
  }

  return {
    kind: 'found',
    snapshot: {
      displayName,
      summary: summary === '' ? null : summary,
      url: `${where.baseUrl}/${where.collection}/${encodeURIComponent(record.id)}`,
      source: where.source,
    },
  }
}

async function searchKelpie(dependencies: KelpieProviderDependencies, request: ExternalSearchRequest): Promise<ExternalSearchResult> {
  const collection = requireCollection(request.objectType)
  const connection = await usableConnection(dependencies, request.workspaceId)

  if (connection.kind !== 'usable') {
    return connection
  }

  if (!dependencies.searchBudget.take(request.workspaceId, request.callerKey)) {
    dependencies.logger.info('kelpie: search refused by the search budget', { workspaceId: request.workspaceId, objectType: request.objectType })
    return { kind: 'unavailable', reason: 'rate_limited', message: SEARCH_RATE_LIMITED_MESSAGE }
  }

  const key = openKey(dependencies, connection, request.workspaceId)

  if (key.kind !== 'opened') {
    return key
  }

  const found = await dependencies.client.search(connection.baseUrl, key.apiKey, collection, request.query, request.limit)

  // Never the query: the log carries ids and codes only.
  dependencies.logger.info('kelpie: search', {
    workspaceId: request.workspaceId,
    objectType: request.objectType,
    result: found.kind,
    failure: found.kind === 'failing' ? found.failure : null,
    count: found.kind === 'found' ? found.items.length : null,
  })

  if (found.kind === 'failing') {
    return { kind: 'unavailable', reason: found.failure, message: found.failure === 'rate_limited' ? SEARCH_RATE_LIMITED_MESSAGE : KELPIE_FAILURE_MESSAGES[found.failure] }
  }

  return { kind: 'found', items: searchItems(found.items), createUrl: `${connection.baseUrl}/${collection}` }
}

/**
 * Kelpie's results, cleaned like a snapshot. A result whose id could not be
 * a Kelpie id, or whose name has nothing visible, is dropped: picking it
 * could never add a reference. Pure.
 */
function searchItems(items: readonly KelpieSearchItem[]): readonly ExternalSearchItem[] {
  return items.flatMap((item) => {
    const displayName = truncateText(cleanName(item.title), EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)

    if (!isKelpieId(item.id) || displayName === '') {
      return []
    }

    const description = item.subtitle === null ? '' : truncateText(cleanName(item.subtitle), EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)
    const detail = item.snippet === null ? '' : truncateText(cleanMultiline(item.snippet), EXTERNAL_REF_SUMMARY_MAX_CHARACTERS)

    return [{ externalId: item.id, displayName, description: description === '' ? null : description, detail: detail === '' ? null : detail }]
  })
}

/** A name on one line, with hidden characters removed and spaces collapsed. Pure. */
function cleanName(text: string): string {
  // Line breaks and tabs become spaces first, so stripping them does not join two words.
  return stripHiddenCharacters(text.replace(/\s+/gu, ' ')).replace(/ {2,}/gu, ' ').trim()
}

/** A summary that may span lines, with hidden characters other than line feeds and tabs removed. Pure. */
function cleanMultiline(text: string): string {
  return stripHiddenMultilineCharacters(text.replace(/\r\n?/gu, '\n')).trim()
}
