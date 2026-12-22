import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import type { Logger } from '../logger.ts'
import { KELPIE_PROVIDER_DECLARATION } from './kelpieProvider.ts'
import type {
  ExternalAddress,
  ExternalContactsRequest,
  ExternalContactsResult,
  ExternalFetchRequest,
  ExternalFetchResult,
  ExternalRefProviderDeclaration,
  ExternalSearchRequest,
  ExternalSearchResult,
} from './provider.ts'

/**
 * How an instance chooses its external reference providers (VEL-763,
 * ADR-0026). It lists `KELPIE_PROVIDER` to turn Kelpie on, and adds its own
 * with `defineExternalRefProvider`. An instance that lists none has none.
 *
 * What a provider of the instance's own answers is not trusted: core wraps
 * each one in `guardedProvider.ts`.
 */

/**
 * What core gives a provider of the instance's own. There is no database,
 * settings, cipher or job queue here, so a provider has no way to store a
 * secret in Lumen. One that must needs its own ADR first.
 */
export interface ExternalRefProviderCore {
  /** Log ids only, never names, queries or text. */
  readonly logger: Logger
  readonly now: () => Date
}

/** There is no Settings screen to connect a provider of the instance's own, so it says why in an `unavailable` instead. */
type NoConnection<Result extends { readonly kind: string }> = Exclude<Result, { readonly kind: 'not_connected' }>

/** The working half of a provider of the instance's own. Core stops waiting for an answer after 10 seconds. */
export interface InstanceProviderMethods {
  /** Reads a pasted id or web address, or null when it is neither. Must also read every id `search` gives. */
  readonly parseAddress: (input: string) => ExternalAddress | null
  readonly fetch: (request: ExternalFetchRequest) => Promise<NoConnection<ExternalFetchResult>>
  /** There when the declaration is `searchable`, and only then. */
  readonly search?: (request: ExternalSearchRequest) => Promise<NoConnection<ExternalSearchResult>>
  /** There when an object type declares `contacts`, and only then. */
  readonly contacts?: (request: ExternalContactsRequest) => Promise<NoConnection<ExternalContactsResult>>
}

export interface InstanceProviderSpec {
  readonly declaration: ExternalRefProviderDeclaration
  /** Called once, when the web service starts. `core` works once the server has started, so keep it here and use it in a method. */
  readonly create: (core: ExternalRefProviderCore) => InstanceProviderMethods
}

/** What core reads of a listed provider. */
export type InstanceProviderParts = { readonly kind: 'kelpie'; readonly declaration: ExternalRefProviderDeclaration } | ({ readonly kind: 'own' } & InstanceProviderSpec)

/** A provider an instance lists. Only core looks inside. */
export class InstanceProvider {
  readonly #parts: InstanceProviderParts

  constructor(parts: InstanceProviderParts) {
    this.#parts = parts
  }

  /** Null for a value that is neither `KELPIE_PROVIDER` nor made by `defineExternalRefProvider`. */
  static partsOf(provider: unknown): InstanceProviderParts | null {
    return typeof provider === 'object' && provider !== null && #parts in provider ? provider.#parts : null
  }
}

/** Kelpie, the CRM. Core builds it. Listing it turns on its routes, jobs and settings, and makes SECRET_ENCRYPTION_KEY required. */
export const KELPIE_PROVIDER: InstanceProvider = new InstanceProvider({ kind: 'kelpie', declaration: KELPIE_PROVIDER_DECLARATION })

export function defineExternalRefProvider({ declaration, create }: InstanceProviderSpec): InstanceProvider {
  return new InstanceProvider({ kind: 'own', declaration, create })
}

export interface ProviderCoreHandle {
  readonly core: ExternalRefProviderCore
  readonly start: (given: ExternalRefProviderCore) => void
}

/** A core that exists before the server does, so `create` runs with the rest of the instance's checks. */
export function createProviderCoreHandle(): ProviderCoreHandle {
  let started: ExternalRefProviderCore | null = null

  const given = (): ExternalRefProviderCore => {
    if (started === null) {
      throw new InvalidInstanceError('it used core before the server started. Keep core in create, and use it in a method')
    }

    return started
  }

  return {
    core: {
      logger: {
        debug: (message, fields) => given().logger.debug(message, fields),
        info: (message, fields) => given().logger.info(message, fields),
        warn: (message, fields) => given().logger.warn(message, fields),
        error: (message, fields) => given().logger.error(message, fields),
      },
      now: () => given().now(),
    },
    start: (core) => {
      if (started !== null) {
        throw new Error('This provider has already started')
      }

      started = core
    },
  }
}
