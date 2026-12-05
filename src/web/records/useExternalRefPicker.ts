import { useState } from 'react'
import type { KeyboardEvent } from 'react'

import { nextActive } from '../search/useSuggestions.ts'
import type { ExternalSearchItem } from './recordApi.ts'
import { useExternalSearch } from './useExternalSearch.ts'
import type { ExternalSearch } from './useExternalSearch.ts'

/**
 * The external reference picker's behaviour (VEL-558): the search as the
 * person types, and what each key does. `ExternalRefPicker.tsx` only draws
 * it, as `RecordPicker.tsx` draws `useRecordPicker.ts`.
 */

export interface ExternalRefPickerTarget {
  readonly workspaceSlug: string
  readonly recordId: string
  /** The record's revision. A new one means its references may have changed, so an earlier answer is not shown again. */
  readonly revision: number
  readonly provider: string
  readonly objectType: string
  /** True while a picked item is being added. Nothing is picked and no typing is taken until it ends. */
  readonly busy: boolean
  /** Adds the picked item. True when it was added, which clears the field. */
  readonly onPick: (item: ExternalSearchItem) => Promise<boolean>
}

export interface ExternalRefPickerState {
  readonly text: string
  readonly search: ExternalSearch
  readonly items: readonly ExternalSearchItem[]
  /** The list shows: open, with something in it. */
  readonly expanded: boolean
  readonly active: number | null
  readonly activeItem: ExternalSearchItem | undefined
  readonly onTextChange: (text: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  readonly onFocus: () => void
  readonly onBlur: () => void
  readonly pick: (item: ExternalSearchItem) => void
}

/**
 * The picker's state and handlers. Arrow keys move through the items, Enter
 * picks the highlighted one and never submits a form, and Escape closes the
 * list, then clears the text. Enter that ends an IME composition only
 * confirms the text. An item the record already points at is never picked.
 */
export function useExternalRefPicker(target: ExternalRefPickerTarget): ExternalRefPickerState {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<number | null>(null)
  // Counts picks that worked, so the answer from before a pick is never shown after it, even before the record is read again.
  const [picks, setPicks] = useState(0)
  const { workspaceSlug, recordId, provider, objectType, busy, onPick } = target
  const search = useExternalSearch({ workspaceSlug, recordId, provider, objectType, version: `${target.revision}:${picks}` }, text)
  const items = search.kind === 'loaded' ? search.items : []
  const expanded = open && items.length > 0
  const activeItem = expanded && active !== null ? items[active] : undefined

  const close = (): void => {
    setOpen(false)
    setActive(null)
  }

  const pick = (item: ExternalSearchItem): void => {
    if (item.alreadyLinked || busy) {
      return
    }

    close()
    void onPick(item).then((added) => {
      if (added) {
        setPicks((count) => count + 1)
        setText('')
      }
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return
    }

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (items.length > 0) {
          event.preventDefault()
          setOpen(true)
          setActive(nextActive(event.key, items.length, open, active))
        }

        return
      case 'Enter':
        // Nothing is added until an item is picked, so Enter here never submits a form.
        event.preventDefault()

        if (activeItem !== undefined) {
          pick(activeItem)
        }

        return
      case 'Escape':
        event.preventDefault()

        if (expanded) {
          close()
        } else if (!busy) {
          setText('')
        }
    }
  }

  return {
    text,
    search,
    items,
    expanded,
    active,
    activeItem,
    onTextChange: (next) => {
      if (busy) {
        return
      }

      setText(next)
      setOpen(true)
      setActive(null)
    },
    onKeyDown,
    onFocus: () => setOpen(true),
    // A highlight left from before would be picked by Enter on the next focus, unseen.
    onBlur: close,
    pick,
  }
}
