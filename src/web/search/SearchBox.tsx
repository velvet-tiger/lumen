import { SearchIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useNavigate } from 'react-router'

import { messageOf } from '../api/request.ts'
import { humanise } from '../records/fieldControls.ts'
import { cn } from '../lib/cn.ts'
import { useRail } from '../shell/sections.ts'
import { suggestRecords } from './searchApi.ts'
import type { SearchSuggestion } from './searchApi.ts'
import { searchRefusalMessage } from './searchMessages.ts'
import { foundRecordPath, searchResultsPath } from './searchPaths.ts'

/** How long typing must pause before suggestions are asked for. */
const SUGGEST_DELAY_MS = 200

/** Where the suggestions for the current text have got to. */
type Suggestions =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loaded'; readonly text: string; readonly items: readonly SearchSuggestion[] }
  | { readonly kind: 'failed'; readonly text: string; readonly message: string }

const IDLE: Suggestions = { kind: 'idle' }

export type SearchBoxProps = {
  /** The workspace whose search section the results page opens in. */
  readonly workspaceSlug: string
  /** The search section's slug. */
  readonly searchSlug: string
  /** Called after the box navigates, so a mobile drawer can close. */
  readonly onNavigate?: () => void
  readonly className?: string
}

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
function announcement(suggestions: Suggestions): string {
  switch (suggestions.kind) {
    case 'idle':
      return ''
    case 'failed':
      return `Could not load suggestions: ${suggestions.message}`
    case 'loaded':
      return suggestions.items.length === 1 ? '1 suggestion.' : `${suggestions.items.length} suggestions.`
  }
}

/**
 * The search box: a combobox that offers matching titles as the person types
 * (WAI-ARIA combobox pattern with a listbox popup). Arrow keys move through
 * the suggestions, Enter opens the chosen record or, with none chosen, the
 * results page, and Escape closes the list, then clears the text.
 */
export function SearchBox({ workspaceSlug, searchSlug, onNavigate, className }: SearchBoxProps) {
  const rail = useRail()
  const navigate = useNavigate()
  const id = useId()
  const listId = `${id}-suggestions`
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
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (items.length === 0) {
          return
        }

        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        const from = !open || active === null ? (step === 1 ? -1 : items.length) : active
        setOpen(true)
        setActive((from + step + items.length) % items.length)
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

  return (
    <div className={cn('relative', className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
      <input
        type="search"
        role="combobox"
        aria-label="Search"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={activeItem === undefined ? undefined : `${id}-option-${activeItem.id}`}
        autoComplete="off"
        placeholder="Search"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setOpen(true)
          setActive(null)
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className={cn(
          'h-9 w-full min-w-0 rounded-md border border-border bg-surface pr-3 pl-9 text-sm text-ink placeholder:text-ink-muted hover:border-border-strong',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        )}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Suggestions"
        hidden={!expanded}
        className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-md"
      >
        {items.map((item, index) => (
          <li
            key={item.id}
            id={`${id}-option-${item.id}`}
            role="option"
            aria-selected={index === active}
            // Keeps focus in the box, so the blur does not close the list before the click lands.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(item)}
            className={cn('flex cursor-pointer flex-col px-3 py-2 text-sm', index === active ? 'bg-accent-soft' : 'hover:bg-sidebar-hover')}
          >
            <span className="truncate font-medium text-ink">{item.title}</span>
            <span className="truncate text-xs text-ink-muted">
              {humanise(item.type)} in {item.workspace.name}
              {item.archived ? ', archived' : ''}
            </span>
          </li>
        ))}
      </ul>
      <p aria-live="polite" className="sr-only">
        {open ? announcement(suggestions) : ''}
      </p>
    </div>
  )
}
