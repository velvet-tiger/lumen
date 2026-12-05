import { useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useNavigate } from 'react-router'

import { useRail } from '../shell/sections.ts'
import type { SearchSuggestion } from './searchApi.ts'
import { foundRecordPath, searchResultsPath } from './searchPaths.ts'
import { nextActive, useSuggestions } from './useSuggestions.ts'
import type { Suggestions } from './useSuggestions.ts'

/**
 * The search box's behaviour (VEL-538): what each key and choice does, over
 * the suggestions from `useSuggestions.ts`. `SearchBox.tsx` only draws it.
 */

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
