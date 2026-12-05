import { useEffect, useState } from 'react'

import { messageOf } from '../api/request.ts'
import { suggestRecords } from './searchApi.ts'
import type { SearchSuggestion } from './searchApi.ts'
import { searchRefusalMessage } from './searchMessages.ts'

/**
 * Title suggestions as a person types (VEL-538), shared by the search box
 * and the Links panel's record picker (VEL-600). Each draws its own list.
 */

/** How long typing must pause before suggestions are asked for. */
const SUGGEST_DELAY_MS = 200

/** Where the suggestions for the current text have got to. */
export type Suggestions =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loaded'; readonly text: string; readonly items: readonly SearchSuggestion[] }
  | { readonly kind: 'failed'; readonly text: string; readonly message: string }

const IDLE: Suggestions = { kind: 'idle' }

/** The answer and the text and type it was for, so an answer for other input is never shown. */
interface Answer {
  readonly type: string | null
  readonly suggestions: Suggestions
}

const NO_ANSWER: Answer = { type: null, suggestions: IDLE }

/**
 * Suggestions for `text` after typing pauses, from every workspace the
 * person reaches. With `type`, only records of that type. A read still in
 * flight when the text or type changes is aborted, so an old answer never
 * replaces a newer one.
 */
export function useSuggestions(text: string, type: string | null = null): Suggestions {
  const [answer, setAnswer] = useState<Answer>(NO_ANSWER)
  const wanted = text.trim()

  useEffect(() => {
    if (wanted === '') {
      return undefined
    }

    const controller = new AbortController()
    const settle = (suggestions: Suggestions): void => {
      if (!controller.signal.aborted) {
        setAnswer({ type, suggestions })
      }
    }
    const timer = setTimeout(() => {
      suggestRecords(wanted, controller.signal, type).then(
        (result) =>
          settle(
            result.kind === 'ok'
              ? { kind: 'loaded', text: wanted, items: result.value }
              : { kind: 'failed', text: wanted, message: searchRefusalMessage(result.error) },
          ),
        (error: unknown) => settle({ kind: 'failed', text: wanted, message: messageOf(error) }),
      )
    }, SUGGEST_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [wanted, type])

  const { suggestions } = answer

  return suggestions.kind !== 'idle' && suggestions.text === wanted && answer.type === type ? suggestions : IDLE
}

/** What a live region says about the list. */
export function announcement(suggestions: Suggestions): string {
  switch (suggestions.kind) {
    case 'idle':
      return ''
    case 'failed':
      return `Could not load suggestions: ${suggestions.message}`
    case 'loaded':
      return suggestions.items.length === 1 ? '1 suggestion.' : `${suggestions.items.length} suggestions.`
  }
}

/** The next highlighted index for an arrow key, wrapping at both ends. `count` is above 0. Pure. */
export function nextActive(key: 'ArrowDown' | 'ArrowUp', count: number, open: boolean, active: number | null): number {
  const step = key === 'ArrowDown' ? 1 : -1
  const from = !open || active === null ? (step === 1 ? -1 : count) : active

  return (from + step + count) % count
}
