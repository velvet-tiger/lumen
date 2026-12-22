import type { FieldControl, ScalarControl } from './fieldControls.ts'
import { contractingEntityName, humanise } from './fieldControls.ts'
import type { OwnerCandidate } from './recordApi.ts'
import { ownerName } from './useRecordType.ts'
import { formatCalendarDate } from './recordLabels.ts'

/**
 * One typed field's stored value, read-only, for the detail screen. Driven
 * by the field's control, so it works for any type.
 */

const EMPTY = <span className="text-ink-faint">None</span>

/** True for an address the browser may open as a link. Anything else shows as text. */
function isWebAddress(value: string): boolean {
  return /^https?:\/\//iu.test(value)
}

function ExternalLink({ href, children }: { readonly href: string; readonly children: string }) {
  return (
    <a className="text-accent underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

function scalarText(control: ScalarControl, value: unknown, candidates: readonly OwnerCandidate[]): string | null {
  if (control.kind === 'boolean') {
    return value === true ? 'Yes' : value === false ? 'No' : null
  }

  if (typeof value === 'number') {
    return String(value)
  }

  if (typeof value !== 'string' || value === '') {
    return null
  }

  if (control.kind === 'select') {
    return humanise(value)
  }

  if (control.kind === 'person') {
    return ownerName(candidates, value)
  }

  return control.kind === 'date' ? formatCalendarDate(value) : value
}

function ScalarValueView({ control, value, candidates }: { readonly control: ScalarControl; readonly value: unknown; readonly candidates: readonly OwnerCandidate[] }) {
  const text = scalarText(control, value, candidates)

  if (text === null) {
    return EMPTY
  }

  if (control.kind === 'text' && control.inputType === 'url' && isWebAddress(text)) {
    return <ExternalLink href={text}>{text}</ExternalLink>
  }

  // Email addresses read in the mono face, so each one reads as a fixed string.
  if (control.kind === 'text' && control.inputType === 'email') {
    return <span className="font-mono">{text}</span>
  }

  return <span className={control.kind === 'multiline' ? 'whitespace-pre-wrap' : undefined}>{text}</span>
}

/**
 * One row of a list field. A row with one web address shows as a link,
 * named by its other cells. Anything else shows each cell.
 */
function RowView({ columns, row, candidates }: { readonly columns: readonly ScalarControl[]; readonly row: unknown; readonly candidates: readonly OwnerCandidate[] }) {
  const cells = typeof row === 'object' && row !== null && !Array.isArray(row) ? Object.entries(row) : []
  const cell = (key: string): unknown => cells.find(([name]) => name === key)?.[1]
  const addresses = columns.filter((column) => column.kind === 'text' && column.inputType === 'url')
  const address = addresses.length === 1 && addresses[0] !== undefined ? cell(addresses[0].key) : undefined

  if (typeof address === 'string' && isWebAddress(address)) {
    const name = columns
      .filter((column) => column !== addresses[0])
      .map((column) => scalarText(column, cell(column.key), candidates))
      .filter((text): text is string => text !== null)
      .join(', ')

    return <ExternalLink href={address}>{name === '' ? address : name}</ExternalLink>
  }

  return (
    <span>
      {columns.map((column, index) => (
        <span key={column.key}>
          {index > 0 ? ', ' : null}
          {column.label}: <ScalarValueView control={column} value={cell(column.key)} candidates={candidates} />
        </span>
      ))}
    </span>
  )
}

export function FieldValue({
  control,
  value,
  candidates,
}: {
  readonly control: FieldControl
  readonly value: unknown
  /** To name a Person a field holds. */
  readonly candidates: readonly OwnerCandidate[]
}) {
  if (control.kind === 'unsupported') {
    return <span className="text-danger">Lumen cannot show this field: it is {control.reason}.</span>
  }

  if (control.kind === 'contractingEntities') {
    // A revision from before ADR-0025 holds one value as text, such as `both`.
    const keys = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item: unknown): item is string => typeof item === 'string') : []

    return keys.length === 0 ? EMPTY : <span>{keys.map((key) => contractingEntityName(control.entities, key)).join(', ')}</span>
  }

  if (control.kind === 'contractingEntity') {
    return typeof value === 'string' && value !== '' ? <span>{contractingEntityName(control.entities, value)}</span> : EMPTY
  }

  if (control.kind === 'list') {
    const items = Array.isArray(value) ? value.filter((item: unknown): item is string => typeof item === 'string') : []

    return items.length === 0 ? EMPTY : <span>{items.join(', ')}</span>
  }

  if (control.kind !== 'rows') {
    return <ScalarValueView control={control} value={value} candidates={candidates} />
  }

  if (!Array.isArray(value) || value.length === 0) {
    return EMPTY
  }

  return (
    <ul className="flex flex-col gap-1">
      {value.map((row: unknown, index) => (
        // Rows have no id of their own; their order is their identity here.
        <li key={index}>
          <RowView columns={control.columns} row={row} candidates={candidates} />
        </li>
      ))}
    </ul>
  )
}
