import { eq } from 'drizzle-orm'

import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import type { DatabaseExecutor } from '../db/connection.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { KELPIE_FAILURE_MESSAGES } from '../kelpie/kelpieClient.ts'
import type { KelpieClient, KelpieCollection } from '../kelpie/kelpieClient.ts'
import type { Logger } from '../logger.ts'
import {
  EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS,
  EXTERNAL_REF_ID_MAX_CHARACTERS,
  EXTERNAL_REF_SUMMARY_MAX_CHARACTERS,
  truncateText,
} from './provider.ts'
import type { ExternalAddress, ExternalFetchRequest, ExternalFetchResult, ExternalRefProvider, ExternalRefProviderDeclaration } from './provider.ts'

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

export interface KelpieProviderDependencies {
  readonly db: DatabaseExecutor
  readonly cipher: SecretCipher
  readonly client: KelpieClient
  readonly logger: Logger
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
  }
}

async function fetchKelpieRecord(dependencies: KelpieProviderDependencies, request: ExternalFetchRequest): Promise<ExternalFetchResult> {
  const collection = collectionOf(request.objectType)

  // The service checks the object type against the registry, so only a bug gets here.
  if (collection === null) {
    throw new Error(`Kelpie has no object type "${request.objectType}"`)
  }

  if (!isKelpieId(request.externalId)) {
    return { kind: 'not_found' }
  }

  const [connection] = await dependencies.db
    .select({ baseUrl: kelpieConnection.baseUrl, sealedKey: kelpieConnection.sealedKey, kelpieWorkspaceId: kelpieConnection.kelpieWorkspaceId })
    .from(kelpieConnection)
    .where(eq(kelpieConnection.workspaceId, request.workspaceId))

  if (connection === undefined || connection.sealedKey === null) {
    return { kind: 'not_connected' }
  }

  if (request.expectedSource !== null && connection.kelpieWorkspaceId !== null && connection.kelpieWorkspaceId !== request.expectedSource) {
    return { kind: 'unavailable', reason: SOURCE_CHANGED, message: SOURCE_CHANGED_MESSAGE }
  }

  let apiKey: string

  try {
    apiKey = dependencies.cipher.open(connection.sealedKey, request.workspaceId)
  } catch (error: unknown) {
    // A saved key that will not open needs the owner to connect again. Anything else is a bug.
    if (error instanceof SecretOpenError) {
      return { kind: 'unavailable', reason: 'key_unreadable', message: KELPIE_FAILURE_MESSAGES.key_unreadable }
    }

    throw error
  }

  const read = await dependencies.client.getRecord(connection.baseUrl, apiKey, collection, request.externalId)

  dependencies.logger.info('kelpie: record read', { workspaceId: request.workspaceId, objectType: request.objectType, result: read.kind, failure: read.kind === 'failing' ? read.failure : null })

  switch (read.kind) {
    case 'not_found':
      return { kind: 'not_found' }
    case 'failing':
      return { kind: 'unavailable', reason: read.failure, message: KELPIE_FAILURE_MESSAGES[read.failure] }
    case 'found':
      return {
        kind: 'found',
        snapshot: {
          displayName: truncateText(read.record.name, EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS),
          summary: read.record.summary === null ? null : truncateText(read.record.summary, EXTERNAL_REF_SUMMARY_MAX_CHARACTERS),
          url: `${connection.baseUrl}/${collection}/${encodeURIComponent(read.record.id)}`,
          source: connection.kelpieWorkspaceId,
        },
      }
  }
}
