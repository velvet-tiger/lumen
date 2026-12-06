/**
 * External references (VEL-557, ADR-0026): a Lumen record points at an item
 * in an outside system, without copying it. A **provider** knows one outside
 * system. It names the kinds of item it can point at (its object types),
 * fetches a small snapshot of one item, and may read a pasted address.
 *
 * A provider's declaration is fixed in code. The type registry checks each
 * type's declared references against the declarations at start-up, so a
 * type cannot name a provider or object type that does not exist. The
 * provider's fetch runs only when a person adds or refreshes a reference.
 * Lists and record pages read the stored snapshot, never the outside system.
 *
 * A provider may also search the outside system (VEL-558), so a person can
 * find an item by name instead of pasting its id. Results are never stored:
 * only picking one adds a reference, through the same fetch as a paste.
 */

/** A kind of item a provider can point at, such as a Kelpie company. */
export interface ExternalObjectTypeDeclaration {
  /** Lower-case letters and underscores, such as `company`. Stored in `external_ref.object_type`. */
  readonly name: string
  /** What a person reads, such as "Company". */
  readonly displayName: string
  /** True when a provider can list the people at an item of this kind (VEL-559). Left out: none. */
  readonly contacts?: boolean
}

/** What a provider is, without how it fetches. The type registry reads this. */
export interface ExternalRefProviderDeclaration {
  /** Lower-case letters and underscores, such as `kelpie`. Stored in `external_ref.provider`. */
  readonly name: string
  /** What a person reads, such as "Kelpie". */
  readonly displayName: string
  readonly objectTypes: readonly ExternalObjectTypeDeclaration[]
  /** True when the provider can search the outside system. The provider registry checks the working provider agrees. */
  readonly searchable: boolean
}

export {
  EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS,
  EXTERNAL_REF_ID_MAX_CHARACTERS,
  EXTERNAL_REF_SOURCE_MAX_CHARACTERS,
  EXTERNAL_REF_STATUS_MAX_CHARACTERS,
  EXTERNAL_REF_SUMMARY_MAX_CHARACTERS,
  EXTERNAL_REF_URL_MAX_CHARACTERS,
} from '../db/schema/externalRefs.ts'

/** A small copy of an outside item: all Lumen keeps of it. */
export interface ExternalSnapshot {
  readonly displayName: string
  /** Null when the item has none. */
  readonly summary: string | null
  /** The item's stage or status, as the outside system names it. Null when it has none. */
  readonly status: string | null
  /** Where a person opens the item. Always http or https. */
  readonly url: string
  /** Where in the provider the item lives, such as a Kelpie workspace id. Null when the provider does not know. */
  readonly source: string | null
}

/** What a provider found when asked for one item. */
export type ExternalFetchResult =
  | { readonly kind: 'found'; readonly snapshot: ExternalSnapshot }
  /** The outside system says the item does not exist. */
  | { readonly kind: 'not_found' }
  /** The outside system could not answer. `reason` is a provider code; `message` says it to a person. Nothing about the item is known. */
  | { readonly kind: 'unavailable'; readonly reason: string; readonly message: string }
  /** The workspace has no working connection to the provider. */
  | { readonly kind: 'not_connected' }

/** What a fetch asks for. */
export interface ExternalFetchRequest {
  /** The Lumen workspace whose connection is used. */
  readonly workspaceId: string
  readonly objectType: string
  readonly externalId: string
  /**
   * The source a stored reference came from, or null for a new one. A
   * provider answers `unavailable` when the connection now reaches another
   * source, so a refresh never marks an item gone just because Lumen asked
   * the wrong place.
   */
  readonly expectedSource: string | null
}

/** What a pasted address names: an object type, when the address says it, and the outside id. */
export interface ExternalAddress {
  /** Null for a bare id, which does not say its object type. */
  readonly objectType: string | null
  readonly externalId: string
}

/** What a search asks for. */
export interface ExternalSearchRequest {
  /** The Lumen workspace whose connection is used. */
  readonly workspaceId: string
  readonly objectType: string
  /** Trimmed, and not blank. */
  readonly query: string
  /** The most items to return. */
  readonly limit: number
  /** Names the person who searches, whatever credential they use, so a provider can give each person a share of a limit. Never shown to anyone. */
  readonly callerKey: string
}

/** One item a search found, with its text cleaned and cut to the stored limits. */
export interface ExternalSearchItem {
  readonly externalId: string
  readonly displayName: string
  /** A short line that tells items apart, such as a company's domain. Null when there is none. */
  readonly description: string | null
  /** A piece of the item's own text, such as part of its summary. Null when there is none. */
  readonly detail: string | null
}

/** What a provider found when asked to search. */
export type ExternalSearchResult =
  /** `createUrl` is where a person can create a missing item in the outside system, or null when there is no such place. */
  | { readonly kind: 'found'; readonly items: readonly ExternalSearchItem[]; readonly createUrl: string | null }
  /** The outside system could not answer. As for a fetch. */
  | { readonly kind: 'unavailable'; readonly reason: string; readonly message: string }
  /** The workspace has no working connection to the provider. */
  | { readonly kind: 'not_connected' }

/** A provider: its declaration, how it fetches a snapshot, how it reads a pasted address, how it searches, and how it lists contacts. */
export interface ExternalRefProvider extends ExternalRefProviderDeclaration {
  /** Fetches one item. Every answer is a value, a network fault included. Never holds a database transaction. */
  readonly fetch: (request: ExternalFetchRequest) => Promise<ExternalFetchResult>
  /**
   * Reads a pasted id or address. Null when it is neither. Pure. Left out by
   * a provider that cannot read one; the service then refuses every add
   * through it as `invalid_address`.
   */
  readonly parseAddress?: (input: string) => ExternalAddress | null
  /**
   * Searches the outside system for items of one object type. Every answer
   * is a value. Never holds a database transaction. Left out by a provider
   * whose declaration is not `searchable`. A picked result is added by
   * sending its `externalId` as the address, so a provider that searches
   * must also have `parseAddress`, and it must read each id it returns.
   */
  readonly search?: (request: ExternalSearchRequest) => Promise<ExternalSearchResult>
  /**
   * Lists the people at one item, read live from the outside system (VEL-559).
   * Every answer is a value. Never holds a database transaction. Left out by a
   * provider with no object type that declares `contacts`. A record page calls
   * it on its own request, so it never delays the record.
   */
  readonly contacts?: (request: ExternalContactsRequest) => Promise<ExternalContactsResult>
}

/** What a contacts read asks for: the people at one item. */
export interface ExternalContactsRequest {
  /** The Lumen workspace whose connection is used. */
  readonly workspaceId: string
  readonly objectType: string
  readonly externalId: string
  /** The source the reference was stored with. A provider answers `unavailable` when the connection now reaches another source. */
  readonly expectedSource: string | null
}

/** One person at an item, as the outside system holds them. Read live and never stored by Lumen. */
export interface ExternalContact {
  /** The person's id in the outside system. Not a Lumen record id. */
  readonly externalId: string
  readonly name: string
  /** Null when the outside system holds none. */
  readonly email: string | null
  /** Each title the person holds at the item, cleaned. Empty when none is recorded. */
  readonly titles: readonly string[]
  /** Where a person opens the contact. Always http or https. */
  readonly url: string
}

/** What a contacts read found. `truncated` is true when the outside system holds more than Lumen read. */
export type ExternalContactsResult =
  | { readonly kind: 'found'; readonly contacts: readonly ExternalContact[]; readonly truncated: boolean }
  /** The outside system says the item does not exist, or the id cannot name one. */
  | { readonly kind: 'not_found' }
  /** The outside system could not answer. As for a fetch. */
  | { readonly kind: 'unavailable'; readonly reason: string; readonly message: string }
  /** The workspace has no working connection to the provider. */
  | { readonly kind: 'not_connected' }

/** The providers a service may call, by name. */
export interface ExternalRefProviderRegistry {
  readonly providers: readonly ExternalRefProvider[]
  /** The provider with this name, or null. */
  readonly find: (name: string) => ExternalRefProvider | null
}

/** Thrown when two providers share a name: a bug in the code that registers them. */
export class InvalidExternalRefProviderError extends Error {
  override readonly name = 'InvalidExternalRefProviderError'
}

/**
 * A registry of these providers. Throws when two share a name, when a
 * provider's `searchable` does not match whether it can search, when a
 * provider that searches cannot read an id, or when its contacts do not
 * match whether an object type declares them.
 */
export function createExternalRefProviderRegistry(providers: readonly ExternalRefProvider[]): ExternalRefProviderRegistry {
  const byName = new Map<string, ExternalRefProvider>()

  for (const provider of providers) {
    if (byName.has(provider.name)) {
      throw new InvalidExternalRefProviderError(`External reference provider "${provider.name}" is registered twice`)
    }

    if (provider.searchable !== (provider.search !== undefined)) {
      throw new InvalidExternalRefProviderError(`External reference provider "${provider.name}" says it ${provider.searchable ? 'can' : 'cannot'} search, but ${provider.searchable ? 'has no' : 'has a'} search`)
    }

    // A picked search result is added by its id, through parseAddress.
    if (provider.searchable && provider.parseAddress === undefined) {
      throw new InvalidExternalRefProviderError(`External reference provider "${provider.name}" searches, but cannot read the ids it finds: it has no parseAddress`)
    }

    const declaresContacts = provider.objectTypes.some((objectType) => objectType.contacts === true)

    if (declaresContacts !== (provider.contacts !== undefined)) {
      throw new InvalidExternalRefProviderError(`External reference provider "${provider.name}" ${declaresContacts ? 'declares contacts, but has no contacts' : 'has contacts, but declares none'}`)
    }

    byName.set(provider.name, provider)
  }

  return { providers: [...providers], find: (name) => byName.get(name) ?? null }
}

/** `text` cut to `max` characters, by code point, so a cut never splits a character in two. Pure. */
export function truncateText(text: string, max: number): string {
  const characters = Array.from(text)

  return characters.length <= max ? text : characters.slice(0, max).join('')
}
