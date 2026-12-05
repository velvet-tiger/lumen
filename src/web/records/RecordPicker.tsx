import { useId, useState } from 'react'

import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { cn } from '../lib/cn.ts'
import { SEARCH_TEXT_MAX_CHARACTERS } from '../search/searchApi.ts'
import type { SearchSuggestion } from '../search/searchApi.ts'
import { announcement } from '../search/useSuggestions.ts'
import { humanise } from './fieldControls.ts'
import { useRecordPicker } from './useRecordPicker.ts'
import type { RecordPickerState } from './useRecordPicker.ts'

export interface RecordPickerProps {
  readonly label: string
  /** The record type to offer. */
  readonly type: string
  /** A record never offered, such as the one a link starts from. */
  readonly excludeId: string
  /** The picked record, or null before one is picked. */
  readonly chosen: SearchSuggestion | null
  readonly onChange: (chosen: SearchSuggestion | null) => void
}

/**
 * Picks one record of a type by typing part of its title (VEL-600). Offers
 * matches from every workspace the person reaches, through the search
 * suggest route, so no record is out of reach however many there are.
 * A combobox with a listbox popup (WAI-ARIA combobox pattern), like the
 * search box. Once a record is picked it shows with a button to change it.
 */
export function RecordPicker({ label, type, excludeId, chosen, onChange }: RecordPickerProps) {
  const id = useId()
  const labelId = `${id}-label`
  const inputId = `${id}-input`
  // Where focus goes when one view replaces the other, so a keyboard user keeps their place.
  const [focusAfterSwap, setFocusAfterSwap] = useState<'none' | 'field' | 'change'>('none')
  const labelClass = 'text-sm font-medium text-ink'

  return (
    <div className="flex flex-col gap-1">
      {chosen === null ? (
        <label id={labelId} htmlFor={inputId} className={labelClass}>
          {label}
        </label>
      ) : (
        <span id={labelId} className={labelClass}>
          {label}
        </span>
      )}
      {chosen === null ? (
        <PickerField
          idPrefix={id}
          inputId={inputId}
          labelId={labelId}
          type={type}
          excludeId={excludeId}
          autoFocus={focusAfterSwap === 'field'}
          onChoose={(picked) => {
            setFocusAfterSwap('change')
            onChange(picked)
          }}
        />
      ) : (
        <div className="flex h-10 items-center gap-3 rounded-md border border-input bg-surface pr-1 pl-3 text-sm text-ink" role="group" aria-labelledby={labelId}>
          <span className="min-w-0 flex-1 truncate">
            {chosen.title} ({chosen.workspace.name})
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Change the ${label.toLowerCase()}`}
            autoFocus={focusAfterSwap === 'change'}
            onClick={() => {
              setFocusAfterSwap('field')
              onChange(null)
            }}
          >
            Change
          </Button>
        </div>
      )}
    </div>
  )
}

function PickerField({
  idPrefix,
  inputId,
  labelId,
  type,
  excludeId,
  autoFocus,
  onChoose,
}: {
  readonly idPrefix: string
  readonly inputId: string
  readonly labelId: string
  readonly type: string
  readonly excludeId: string
  readonly autoFocus: boolean
  readonly onChoose: (chosen: SearchSuggestion) => void
}) {
  const picker = useRecordPicker({ type, excludeId, onChoose })
  const listId = `${idPrefix}-options`
  const kind = humanise(type).toLowerCase()

  return (
    <div className="relative">
      <Input
        id={inputId}
        type="search"
        role="combobox"
        aria-labelledby={labelId}
        aria-autocomplete="list"
        aria-expanded={picker.expanded}
        aria-controls={listId}
        aria-activedescendant={picker.activeItem === undefined ? undefined : `${idPrefix}-option-${picker.activeItem.id}`}
        autoComplete="off"
        // The person asked to change the pick, so the field they get back is where they type.
        autoFocus={autoFocus}
        placeholder={`Type part of a ${kind}’s title`}
        maxLength={SEARCH_TEXT_MAX_CHARACTERS}
        value={picker.text}
        onChange={(event) => picker.onTextChange(event.target.value)}
        onKeyDown={picker.onKeyDown}
        onFocus={picker.onFocus}
        onBlur={picker.onBlur}
      />
      <ul
        id={listId}
        role="listbox"
        aria-labelledby={labelId}
        hidden={!picker.expanded}
        // Keeps focus in the field, so the blur does not close the list before a click or a scrollbar drag lands.
        onMouseDown={(event) => event.preventDefault()}
        className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-md"
      >
        {picker.items.map((item, index) => (
          <li
            key={item.id}
            id={`${idPrefix}-option-${item.id}`}
            role="option"
            aria-selected={index === picker.active}
            onClick={() => picker.choose(item)}
            className={cn('flex cursor-pointer flex-col px-3 py-2 text-sm', index === picker.active ? 'bg-accent-soft' : 'hover:bg-sidebar-hover')}
          >
            <span className="truncate font-medium text-ink">{item.title}</span>
            <span className="truncate text-xs text-ink-muted">{item.workspace.name}</span>
          </li>
        ))}
      </ul>
      <PickerStatus picker={picker} kind={kind} />
    </div>
  )
}

/** A visible line when nothing matches or the suggestions failed, and a live region for screen readers. */
function PickerStatus({ picker, kind }: { readonly picker: RecordPickerState; readonly kind: string }) {
  const { suggestions } = picker
  const noMatch = `No ${kind} has a title that matches.`
  const visible = suggestions.kind === 'failed' ? `Could not load records: ${suggestions.message}` : picker.empty ? noMatch : null
  // Counts what is offered, after the excluded record is left out.
  const spoken = suggestions.kind === 'loaded' ? (picker.items.length === 0 ? noMatch : announcement({ ...suggestions, items: picker.items })) : announcement(suggestions)

  return (
    <>
      {visible === null ? null : <p className="mt-1 text-sm font-normal text-ink-muted">{visible}</p>}
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
    </>
  )
}
