import { useEffect, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useNavigate } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useRail } from '../shell/sections.ts'
import { suggestRecords } from './searchApi.ts'
import type { SearchSuggestion } from './searchApi.ts'
import { searchRefusalMessage } from './searchMessages.ts'
import { foundRecordPath, searchResultsPath } from './searchPaths.ts'

/**
 * The search box's behaviour (VEL-538): suggestions as the person types, and
 * what each key and choice does. `SearchBox.tsx` only draws it.
 */

/** How long typing must pause before suggestions are asked for. */
const SUGGEST_DELAY_MS = 200

/** Where the suggestions for the current text have got to. */
export type Suggestions =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loaded'; readonly text: string; readonly items: readonly SearchSuggestion[] }
  | { readonly kind: 'failed'; readonly text: string; readonly message: string }

const IDLE: Suggestions = { kind: 'idle' }

/**
 * Suggestions for `text` after typing pauses, from every workspace the
 * person reaches. A read still in flight when the text changes is aborted,
 * so an old answer never replaces a newer one.
 */
function useSuggestions(text: string): Suggestions {
  const [state, setState] = useState<Suggestions>(IDLE)
  const wanted = text.trim()

  useEffect(() => {
    if (wanted === '') {
      return undefined
    }

    const controller = new AbortController()
    const timer = setTimeout(() => {
      suggestRecords(wanted, controller.signal).then(
        (result) => {
          if (!controller.signal.aborted) {
            setState(
              result.kind === 'ok'
                ? { kind: 'loaded', text: wanted, items: result.value }
                : { kind: 'failed', text: wanted, message: searchRefusalMessage(result.error) },
            )
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setState({ kind: 'failed', text: wanted, message: messageOf(error) })
          }
        },
      )
    }, SUGGEST_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [wanted])

  // An answer for other text is never shown.
  return state.kind !== 'idle' && state.text === wanted ? state : IDLE
}

/** What the live region says about the list. */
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

/** Where the results page and the record screens are, and who to tell after a navigation. */
export interface SearchBoxTarget {
  /** The workspace whose search section the results page opens in. */
  readonly workspaceSlug: string
  /** The search section's slug. */
  readonly searchSlug: string
  /** Called after the box navigates, so a mobile drawer can close. */
  readonly onNavigate?: () => void
}

/** The box's state, and the handlers its input and options call. */
export interface SearchBoxState {
  readonly text: string
  readonly open: boolean
  readonly suggestions: Suggestions
  readonly items: readonly SearchSuggestion[]
  /** The list shows: open, with something in it. */
  readonly expanded: boolean
  /** The index of the highlighted suggestion, or null. */
  readonly active: number | null
  readonly activeItem: SearchSuggestion | undefined
  readonly onTextChange: (text: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  readonly onFocus: () => void
  readonly onBlur: () => void
  readonly choose: (suggestion: SearchSuggestion) => void
}

/** The next highlighted index for an arrow key, wrapping at both ends. Pure. */
function nextActive(key: 'ArrowDown' | 'ArrowUp', count: number, open: boolean, active: number | null): number {
  const step = key === 'ArrowDown' ? 1 : -1
  const from = !open || active === null ? (step === 1 ? -1 : count) : active

  return (from + step + count) % count
}

/**
 * The search box's state and handlers. Arrow keys move through the
 * suggestions, Enter opens the chosen record or, with none chosen, the
 * results page, and Escape closes the list, then clears the text. Enter
 * that ends an IME composition only confirms the text.
 */
export function useSearchBox({ workspaceSlug, searchSlug, onNavigate }: SearchBoxTarget): SearchBoxState {
  const rail = useRail()
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<number | null>(null)
  const suggestions = useSuggestions(text)
  const items = suggestions.kind === 'loaded' ? suggestions.items : []
  const expanded = open && items.length > 0
  const activeItem = expanded && active !== null ? items[active] : undefined

  const go = (path: string): void => {
    setText('')
    setOpen(false)
    setActive(null)
    void navigate(path)
    onNavigate?.()
  }

  const choose = (suggestion: SearchSuggestion): void => {
    // A type no section lists has no screen, so the results page shows it instead.
    go(foundRecordPath(rail, suggestion) ?? searchResultsPath(workspaceSlug, searchSlug, suggestion.title))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return
    }

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (items.length > 0) {
          event.preventDefault()
          setOpen(true)
          setActive(nextActive(event.key, items.length, open, active))
        }

        return
      }
      case 'Enter': {
        event.preventDefault()

        if (activeItem !== undefined) {
          choose(activeItem)
        } else if (text.trim() !== '') {
          go(searchResultsPath(workspaceSlug, searchSlug, text.trim()))
        }

        return
      }
      case 'Escape': {
        event.preventDefault()

        if (expanded) {
          setOpen(false)
          setActive(null)
        } else {
          setText('')
        }
      }
    }
  }

  return {
    text,
    open,
    suggestions,
    items,
    expanded,
    active,
    activeItem,
    onTextChange: (next) => {
      setText(next)
      setOpen(true)
      setActive(null)
    },
    onKeyDown,
    onFocus: () => setOpen(true),
    onBlur: () => setOpen(false),
    choose,
  }
}
