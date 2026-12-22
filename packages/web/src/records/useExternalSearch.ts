import { useEffect, useState } from 'react'

import { messageOf } from '../api/request.ts'
import { searchExternalRefs } from './recordApi.ts'
import type { ExternalSearchItem } from './recordApi.ts'
import { externalRefRefusalMessage } from './recordMessages.ts'

/**
 * Items in an outside system, found by name as a person types (VEL-558),
 * for the External references panel's picker. Like `search/useSuggestions.ts`:
 * it asks once typing pauses, and aborts a read still in flight when the
 * text, the kind of item or the version changes, so an old answer never
 * replaces a newer one.
 */

/** How long typing must pause before the outside system is asked. Each search counts against the workspace's budget. */
export const EXTERNAL_SEARCH_DELAY_MS = 300
/** The fewest characters searched for. The server refuses fewer. */
export const EXTERNAL_SEARCH_MIN_CHARACTERS = 2
/** The most characters searched for. The server refuses more. */
export const EXTERNAL_SEARCH_MAX_CHARACTERS = 200

/** What to search: the record, and the provider and object type it may point at. */
export interface ExternalSearchTarget {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly provider: string
  readonly objectType: string
  /**
   * Changes whenever the record's references may have changed, such as after
   * a pick or a new revision. An answer from an earlier version is never
   * shown again, so an item just added is never offered as not linked.
   */
  readonly version: string
}

/** Where the search for the current text has got to. */
export type ExternalSearch =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loaded'; readonly text: string; readonly items: readonly ExternalSearchItem[]; readonly createUrl: string | null }
  | { readonly kind: 'failed'; readonly text: string; readonly message: string }

const IDLE: ExternalSearch = { kind: 'idle' }

/** The answer, and the search it was for, so an answer for other input is never shown. */
interface Answer {
  readonly key: string | null
  readonly search: ExternalSearch
}

/** One string for the parts that pick what is searched. */
function targetKey(target: ExternalSearchTarget): string {
  return JSON.stringify([target.workspaceSlug, target.recordId, target.provider, target.objectType, target.version])
}

/** The message for a refused search: the outside system's own words when it gave some. Pure. */
export function searchFailureMessage(error: string, detail: string | null): string {
  return detail === null ? externalRefRefusalMessage(error) : `Could not search. ${detail}`
}

/** The search for `text` once typing pauses. Idle while the trimmed text is shorter than EXTERNAL_SEARCH_MIN_CHARACTERS. */
export function useExternalSearch(target: ExternalSearchTarget, text: string): ExternalSearch {
  const [answer, setAnswer] = useState<Answer>({ key: null, search: IDLE })
  const wanted = text.trim()
  const key = targetKey(target)
  const { workspaceSlug, recordId, provider, objectType } = target

  useEffect(() => {
    if (Array.from(wanted).length < EXTERNAL_SEARCH_MIN_CHARACTERS) {
      return undefined
    }

    const controller = new AbortController()
    const settle = (search: ExternalSearch): void => {
      if (!controller.signal.aborted) {
        setAnswer({ key, search })
      }
    }
    const timer = setTimeout(() => {
      searchExternalRefs(workspaceSlug, recordId, { provider, objectType, query: wanted }, controller.signal).then(
        (result) =>
          settle(
            result.kind === 'ok'
              ? { kind: 'loaded', text: wanted, items: result.value.items, createUrl: result.value.createUrl }
              : { kind: 'failed', text: wanted, message: searchFailureMessage(result.error, result.detail) },
          ),
        (error: unknown) => settle({ kind: 'failed', text: wanted, message: messageOf(error) }),
      )
    }, EXTERNAL_SEARCH_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [wanted, key, workspaceSlug, recordId, provider, objectType])

  const { search } = answer

  return search.kind !== 'idle' && search.text === wanted && answer.key === key ? search : IDLE
}
