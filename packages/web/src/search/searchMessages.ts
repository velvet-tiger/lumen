import { refusalMessage } from '../api/refusalMessages.ts'

/**
 * What to tell a person when a search route refuses: each key is an `error`
 * code from `packages/server/src/routes/search.ts`. A code with no entry here falls
 * back to the shared messages, such as `rate_limited`.
 */
const SEARCH_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that workspace. It may have been removed, or you may no longer have access.',
  invalid_input: 'Lumen could not search for that. Use 1 to 200 characters, and choose a workspace before a tag.',
  invalid_status: 'That kind of record has no such status. Choose one of the statuses offered.',
  invalid_cursor: 'Lumen could not load more results. Search again.',
  tag_invalid: 'That workspace has no tag of that name. Choose one of the tags offered.',
  invalid_request: 'Lumen could not read that search. Search again from the box.',
}

// A Map, so a code such as `constructor` cannot reach Object's prototype.
const SEARCH_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(SEARCH_MESSAGE_TABLE))

/** Every search code with its own message. */
export const KNOWN_SEARCH_REFUSAL_CODES: readonly string[] = [...SEARCH_MESSAGES.keys()]

/** A readable message for a refusal from a search route. */
export function searchRefusalMessage(code: string): string {
  return SEARCH_MESSAGES.get(code) ?? refusalMessage(code)
}
