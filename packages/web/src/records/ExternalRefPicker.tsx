import { useId } from 'react'

import { Badge } from '../components/ui/badge.tsx'
import { Input } from '../components/ui/input.tsx'
import { cn } from '../lib/cn.ts'
import { isOpenableUrl } from './recordApi.ts'
import type { ExternalSearchItem, RecordType } from './recordApi.ts'
import { useExternalRefPicker } from './useExternalRefPicker.ts'
import type { ExternalRefPickerState } from './useExternalRefPicker.ts'
import { EXTERNAL_SEARCH_MAX_CHARACTERS, EXTERNAL_SEARCH_MIN_CHARACTERS } from './useExternalSearch.ts'
import type { ExternalSearch } from './useExternalSearch.ts'

type Declaration = RecordType['externalRefs'][number]

export interface ExternalRefPickerProps {
  readonly workspaceSlug: string
  readonly recordId: string
  /** The record's revision, so results from before a change are not shown again. */
  readonly revision: number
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
 * record picker; `useExternalRefPicker.ts` holds the behaviour. The list sits
 * in the page, not over it, so the link to create a missing item stays
 * reachable under it. An item the record already points at is shown,
 * marked, and cannot be picked. While a pick is added the field stays
 * focused and read-only, so keyboard and screen reader users keep their place.
 */
export function ExternalRefPicker({ workspaceSlug, recordId, revision, declaration, busy, onPick }: ExternalRefPickerProps) {
  const id = useId()
  const inputId = `${id}-input`
  const listId = `${id}-options`
  const picker = useExternalRefPicker({ workspaceSlug, recordId, revision, provider: declaration.provider, objectType: declaration.objectType, busy, onPick })

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium text-ink">
        Find in {declaration.providerDisplayName}: {declaration.objectTypeDisplayName}
      </label>
      <Input
        id={inputId}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={picker.expanded}
        aria-controls={listId}
        aria-activedescendant={picker.activeItem === undefined ? undefined : `${id}-option-${picker.activeItem.externalId}`}
        aria-busy={busy}
        aria-disabled={busy}
        readOnly={busy}
        autoComplete="off"
        placeholder={`Type at least ${EXTERNAL_SEARCH_MIN_CHARACTERS} characters of its name`}
        maxLength={EXTERNAL_SEARCH_MAX_CHARACTERS}
        value={picker.text}
        onChange={(event) => picker.onTextChange(event.target.value)}
        onKeyDown={picker.onKeyDown}
        onFocus={picker.onFocus}
        onBlur={picker.onBlur}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={`${declaration.objectTypeDisplayName} results`}
        hidden={!picker.expanded}
        // Keeps focus in the field, so the blur does not close the list before a click lands.
        onMouseDown={(event) => event.preventDefault()}
        className="max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1"
      >
        {picker.items.map((item, index) => (
          <PickerOption key={item.externalId} id={`${id}-option-${item.externalId}`} item={item} active={index === picker.active} picker={picker} />
        ))}
      </ul>
      <SearchStatus search={picker.search} providerName={declaration.providerDisplayName} />
    </div>
  )
}

function PickerOption({ id, item, active, picker }: { readonly id: string; readonly item: ExternalSearchItem; readonly active: boolean; readonly picker: ExternalRefPickerState }) {
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={item.alreadyLinked}
      onClick={() => picker.pick(item)}
      className={cn(
        'flex flex-col gap-0.5 px-3 py-2 text-sm',
        item.alreadyLinked ? 'cursor-default opacity-70' : 'cursor-pointer',
        active ? 'bg-accent-soft' : item.alreadyLinked ? null : 'hover:bg-sidebar-hover',
      )}
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{item.displayName}</span>
        {item.alreadyLinked ? <Badge>Already linked</Badge> : null}
      </span>
      {item.description === null ? null : <span className="text-xs text-ink-muted">{item.description}</span>}
      {item.detail === null ? null : <span className="line-clamp-2 text-xs text-ink-muted">{item.detail}</span>}
    </li>
  )
}

/** A line when nothing matches or the search failed, the link to create a missing item, and a live region for screen readers. */
function SearchStatus({ search, providerName }: { readonly search: ExternalSearch; readonly providerName: string }) {
  const noMatch = `Nothing in ${providerName} matches.`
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
