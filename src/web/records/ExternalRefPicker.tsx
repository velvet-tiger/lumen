import { useId, useState } from 'react'
import type { KeyboardEvent } from 'react'

import { Badge } from '../components/ui/badge.tsx'
import { Input } from '../components/ui/input.tsx'
import { cn } from '../lib/cn.ts'
import { nextActive } from '../search/useSuggestions.ts'
import { isOpenableUrl } from './recordApi.ts'
import type { ExternalSearchItem, RecordType } from './recordApi.ts'
import { EXTERNAL_SEARCH_MAX_CHARACTERS, EXTERNAL_SEARCH_MIN_CHARACTERS, useExternalSearch } from './useExternalSearch.ts'
import type { ExternalSearch } from './useExternalSearch.ts'

type Declaration = RecordType['externalRefs'][number]

export interface ExternalRefPickerProps {
  readonly workspaceSlug: string
  readonly recordId: string
  /** The kind of item to find. Its names label everything, so no provider is named in code. */
  readonly declaration: Declaration
  /** True while a picked item is being added. */
  readonly busy: boolean
  /** Adds the picked item. True when it was added, which clears the field. */
  readonly onPick: (item: ExternalSearchItem) => Promise<boolean>
}

/**
 * Finds an item in an outside system by name, and adds it as a reference
 * (VEL-558). A combobox with a listbox (WAI-ARIA combobox pattern), like the
 * record picker. The list sits in the page, not over it, so the link to
 * create a missing item stays reachable under it. An item the record already
 * points at is shown, marked, and cannot be picked.
 *
 * Arrow keys move through the items, Enter picks the highlighted one and
 * never submits a form, and Escape closes the list, then clears the text.
 */
export function ExternalRefPicker({ workspaceSlug, recordId, declaration, busy, onPick }: ExternalRefPickerProps) {
  const id = useId()
  const inputId = `${id}-input`
  const listId = `${id}-options`
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<number | null>(null)
  const search = useExternalSearch({ workspaceSlug, recordId, provider: declaration.provider, objectType: declaration.objectType }, text)
  const items = search.kind === 'loaded' ? search.items : []
  const expanded = open && items.length > 0
  const activeItem = expanded && active !== null ? items[active] : undefined
  const kind = declaration.objectTypeDisplayName.toLowerCase()

  const pick = async (item: ExternalSearchItem): Promise<void> => {
    if (item.alreadyLinked || busy) {
      return
    }

    setOpen(false)
    setActive(null)

    if (await onPick(item)) {
      setText('')
    }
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
          void pick(activeItem)
        }

        return
      case 'Escape':
        event.preventDefault()

        if (expanded) {
          setOpen(false)
          setActive(null)
        } else {
          setText('')
        }
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium text-ink">
        Find a {kind} in {declaration.providerDisplayName}
      </label>
      <Input
        id={inputId}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={activeItem === undefined ? undefined : `${id}-option-${activeItem.externalId}`}
        aria-busy={busy}
        autoComplete="off"
        placeholder={`Type at least ${EXTERNAL_SEARCH_MIN_CHARACTERS} characters of its name`}
        maxLength={EXTERNAL_SEARCH_MAX_CHARACTERS}
        disabled={busy}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setOpen(true)
          setActive(null)
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          setActive(null)
        }}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={`${declaration.objectTypeDisplayName} results`}
        hidden={!expanded}
        // Keeps focus in the field, so the blur does not close the list before a click lands.
        onMouseDown={(event) => event.preventDefault()}
        className="max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1"
      >
        {items.map((item, index) => (
          <li
            key={item.externalId}
            id={`${id}-option-${item.externalId}`}
            role="option"
            aria-selected={index === active}
            aria-disabled={item.alreadyLinked}
            onClick={() => void pick(item)}
            className={cn(
              'flex flex-col gap-0.5 px-3 py-2 text-sm',
              item.alreadyLinked ? 'cursor-default opacity-70' : 'cursor-pointer',
              index === active ? 'bg-accent-soft' : item.alreadyLinked ? null : 'hover:bg-sidebar-hover',
            )}
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-ink">{item.displayName}</span>
              {item.alreadyLinked ? <Badge>Already linked</Badge> : null}
            </span>
            {item.description === null ? null : <span className="text-xs text-ink-muted">{item.description}</span>}
            {item.detail === null ? null : <span className="line-clamp-2 text-xs text-ink-muted">{item.detail}</span>}
          </li>
        ))}
      </ul>
      <SearchStatus search={search} kind={kind} providerName={declaration.providerDisplayName} />
    </div>
  )
}

/** A line when nothing matches or the search failed, the link to create a missing item, and a live region for screen readers. */
function SearchStatus({ search, kind, providerName }: { readonly search: ExternalSearch; readonly kind: string; readonly providerName: string }) {
  const noMatch = `No ${kind} in ${providerName} matches.`
  const visible = search.kind === 'failed' ? search.message : search.kind === 'loaded' && search.items.length === 0 ? noMatch : null
  const spoken = search.kind === 'loaded' ? (search.items.length === 0 ? noMatch : search.items.length === 1 ? '1 result.' : `${search.items.length} results.`) : visible ?? ''
  const createUrl = search.kind === 'loaded' && search.createUrl !== null && isOpenableUrl(search.createUrl) ? search.createUrl : null

  return (
    <>
      {visible === null ? null : <p className="text-sm text-ink-muted">{visible}</p>}
      {createUrl === null ? null : (
        <p className="text-sm text-ink-muted">
          Not in {providerName}?{' '}
          <a className="text-accent hover:underline" href={createUrl} target="_blank" rel="noopener noreferrer">
            Create it in {providerName}
          </a>
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
    </>
  )
}
