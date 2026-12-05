import { useState } from 'react'
import type { KeyboardEvent } from 'react'

import type { SearchSuggestion } from '../search/searchApi.ts'
import { nextActive, useSuggestions } from '../search/useSuggestions.ts'
import type { Suggestions } from '../search/useSuggestions.ts'

/**
 * The record picker's behaviour (VEL-600): suggestions of one type as the
 * person types, and what each key does. `RecordPicker.tsx` only draws it.
 */

export interface RecordPickerTarget {
  /** The record type to offer. */
  readonly type: string
  /** A record never offered, such as the one a link starts from. */
  readonly excludeId: string
  /** Called with the record the person picks. */
  readonly onChoose: (suggestion: SearchSuggestion) => void
}

export interface RecordPickerState {
  readonly text: string
  readonly suggestions: Suggestions
  readonly items: readonly SearchSuggestion[]
  /** The list shows: open, with something in it. */
  readonly expanded: boolean
  /** Open, loaded, and nothing to offer. */
  readonly empty: boolean
  readonly active: number | null
  readonly activeItem: SearchSuggestion | undefined
  readonly onTextChange: (text: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  readonly onFocus: () => void
  readonly onBlur: () => void
  readonly choose: (suggestion: SearchSuggestion) => void
}

/**
 * The picker's state and handlers. Arrow keys move through the
 * suggestions, Enter picks the highlighted one and never submits the form,
 * and Escape closes the list, then clears the text. Enter that ends an IME
 * composition only confirms the text.
 */
export function useRecordPicker({ type, excludeId, onChoose }: RecordPickerTarget): RecordPickerState {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<number | null>(null)
  const suggestions = useSuggestions(text, type)
  const items = suggestions.kind === 'loaded' ? suggestions.items.filter((item) => item.id !== excludeId) : []
  const expanded = open && items.length > 0
  const activeItem = expanded && active !== null ? items[active] : undefined

  const choose = (suggestion: SearchSuggestion): void => {
    setText('')
    setOpen(false)
    setActive(null)
    onChoose(suggestion)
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
        // The form is not ready until a record is picked, so Enter here never submits it.
        event.preventDefault()

        if (activeItem !== undefined) {
          choose(activeItem)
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
    suggestions,
    items,
    expanded,
    empty: open && suggestions.kind === 'loaded' && items.length === 0,
    active,
    activeItem,
    onTextChange: (next) => {
      setText(next)
      setOpen(true)
      setActive(null)
    },
    onKeyDown,
    onFocus: () => setOpen(true),
    // A highlight left from before would be picked by Enter on the next focus, unseen.
    onBlur: () => {
      setOpen(false)
      setActive(null)
    },
    choose,
  }
}
