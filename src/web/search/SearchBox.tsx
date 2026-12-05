import { SearchIcon } from 'lucide-react'
import { useId } from 'react'

import { cn } from '../lib/cn.ts'
import { humanise } from '../records/fieldControls.ts'
import { SEARCH_TEXT_MAX_CHARACTERS } from './searchApi.ts'
import { useSearchBox } from './useSearchBox.ts'
import type { SearchBoxTarget } from './useSearchBox.ts'
import { announcement } from './useSuggestions.ts'

export type SearchBoxProps = SearchBoxTarget & {
  readonly className?: string
}

/**
 * The search box: a combobox that offers matching titles as the person types
 * (WAI-ARIA combobox pattern with a listbox popup). Its behaviour is in
 * `useSearchBox.ts`.
 */
export function SearchBox({ className, ...target }: SearchBoxProps) {
  const box = useSearchBox(target)
  const id = useId()
  const listId = `${id}-suggestions`

  return (
    <div className={cn('relative', className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
      <input
        type="search"
        role="combobox"
        aria-label="Search"
        aria-autocomplete="list"
        aria-expanded={box.expanded}
        aria-controls={listId}
        aria-activedescendant={box.activeItem === undefined ? undefined : `${id}-option-${box.activeItem.id}`}
        autoComplete="off"
        placeholder="Search"
        maxLength={SEARCH_TEXT_MAX_CHARACTERS}
        value={box.text}
        onChange={(event) => box.onTextChange(event.target.value)}
        onKeyDown={box.onKeyDown}
        onFocus={box.onFocus}
        onBlur={box.onBlur}
        className={cn(
          'h-9 w-full min-w-0 rounded-md border border-border bg-surface pr-3 pl-9 text-sm text-ink placeholder:text-ink-muted hover:border-border-strong',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        )}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Suggestions"
        hidden={!box.expanded}
        // Keeps focus in the box, so the blur does not close the list before a click or a scrollbar drag lands.
        onMouseDown={(event) => event.preventDefault()}
        className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-md"
      >
        {box.items.map((item, index) => (
          <li
            key={item.id}
            id={`${id}-option-${item.id}`}
            role="option"
            aria-selected={index === box.active}
            onClick={() => box.choose(item)}
            className={cn('flex cursor-pointer flex-col px-3 py-2 text-sm', index === box.active ? 'bg-accent-soft' : 'hover:bg-sidebar-hover')}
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
        {box.open ? announcement(box.suggestions) : ''}
      </p>
    </div>
  )
}
