import { useState } from 'react'

import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { contractingEntityName, emptyRow, humanise, itemsOf, rowsOf } from './fieldControls.ts'
import type { ControlValue, FieldControl, RowValue, ScalarControl, ScalarValue } from './fieldControls.ts'
import type { OwnerCandidate } from './recordApi.ts'
import { ownerName } from './useRecordType.ts'

/**
 * Inputs for a type's fields, generated from its controls. Each control's
 * kind decides the input: a text box, a text area, a picker, a Person
 * picker, a date, a number, a tick box, or rows or text values with add and
 * remove. Nothing here knows a type.
 */

const TEXTAREA_CLASS =
  'min-h-24 w-full rounded-md border border-input bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-invalid:border-danger'

/** What the person must fix in one field, from the server. */
export type FieldProblems = Readonly<Record<string, readonly string[]>>

function Problems({ id, messages }: { readonly id: string; readonly messages: readonly string[] | undefined }) {
  if (messages === undefined || messages.length === 0) {
    return null
  }

  return (
    <span id={id} className="text-sm font-normal text-danger">
      {messages.join(' ')}
    </span>
  )
}

function labelText(control: ScalarControl | FieldControl): string {
  return control.required ? control.label : `${control.label} (optional)`
}

interface ScalarInputProps {
  readonly control: ScalarControl
  /** The accessible name, when it is not the control's label: a row's cell names its row too. */
  readonly name?: string
  readonly value: ScalarValue
  readonly problems: readonly string[] | undefined
  readonly problemId: string
  /** The Persons a Person picker offers. */
  readonly candidates: readonly OwnerCandidate[]
  readonly onChange: (value: ScalarValue) => void
}

/** The input with its problems below it, outside the label so they do not become part of its name. */
function ScalarInput(props: ScalarInputProps) {
  return (
    <div className="flex flex-col gap-1">
      <ScalarControlInput {...props} />
      <Problems id={props.problemId} messages={props.problems} />
    </div>
  )
}

function ScalarControlInput({ control, name, value, problems, problemId, candidates, onChange }: ScalarInputProps) {
  const text = typeof value === 'string' ? value : ''
  const invalid = problems !== undefined && problems.length > 0
  const described = invalid ? { 'aria-invalid': true, 'aria-describedby': problemId } : {}
  const label = name ?? labelText(control)

  switch (control.kind) {
    case 'boolean':
      return (
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input type="checkbox" className="size-4 accent-accent" checked={value === true} onChange={(event) => onChange(event.target.checked)} {...described} />
          {label}
        </label>
      )
    case 'select':
      return (
        <Label>
          {label}
          <Select value={text} onChange={(event) => onChange(event.target.value)} {...described}>
            <option value="">{control.required ? 'Choose…' : 'None'}</option>
            {control.options.map((option) => (
              <option key={option} value={option}>
                {humanise(option)}
              </option>
            ))}
          </Select>
        </Label>
      )
    case 'person':
      return (
        <Label>
          {label}
          <Select value={text} onChange={(event) => onChange(event.target.value)} {...described}>
            <option value="">{control.required ? 'Choose…' : 'None'}</option>
            {/* A Person the person cannot see still shows, so saving does not change it by accident. */}
            {text !== '' && !candidates.some((candidate) => candidate.id === text) ? <option value={text}>{ownerName(candidates, text)}</option> : null}
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.title}
              </option>
            ))}
          </Select>
        </Label>
      )
    case 'multiline':
      return (
        <Label>
          {label}
          <textarea
            className={TEXTAREA_CLASS}
            value={text}
            {...(control.maxLength === null ? {} : { maxLength: control.maxLength })}
            onChange={(event) => onChange(event.target.value)}
            {...described}
          />
        </Label>
      )
    default:
      return (
        <Label>
          {label}
          <Input
            type={control.kind === 'date' ? 'date' : control.kind === 'number' ? 'number' : control.inputType}
            value={text}
            {...(control.kind === 'number' && control.integer ? { step: 1 } : {})}
            {...(control.kind === 'text' && control.maxLength !== null ? { maxLength: control.maxLength } : {})}
            onChange={(event) => onChange(event.target.value)}
            {...described}
          />
        </Label>
      )
  }
}

type RowsControl = Extract<FieldControl, { kind: 'rows' }>
type ListControl = Extract<FieldControl, { kind: 'list' }>
type ContractingEntitiesControl = Extract<FieldControl, { kind: 'contractingEntities' }>
type ContractingEntityControl = Extract<FieldControl, { kind: 'contractingEntity' }>
type Rows = readonly RowValue[]

function RowsInput({
  control,
  rows,
  problems,
  candidates,
  onChange,
}: {
  readonly control: RowsControl
  readonly rows: Rows
  readonly problems: FieldProblems
  readonly candidates: readonly OwnerCandidate[]
  readonly onChange: (rows: Rows) => void
}) {
  const setCell = (index: number, column: string, value: ScalarValue): void =>
    onChange(rows.map((row, at) => (at === index ? { ...row, [column]: value } : row)))

  return (
    <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium text-ink">{labelText(control)}</legend>
      {control.description === null ? null : <p className="text-sm text-ink-muted">{control.description}</p>}
      <Problems id={`problem-${control.key}`} messages={problems[control.key]} />
      {rows.length === 0 ? <p className="text-sm text-ink-muted">None yet.</p> : null}
      {rows.map((row, index) => (
        // Rows have no id of their own; their position is their identity while the form is open.
        <div key={index} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          {control.columns.map((column) => {
            const path = `${control.key}.${index}.${column.key}`

            return (
              <div key={column.key} className="flex-1">
                <ScalarInput
                  control={column}
                  name={`${column.label} ${index + 1}`}
                  value={row[column.key] ?? ''}
                  problems={problems[path]}
                  problemId={`problem-${path}`}
                  candidates={candidates}
                  onChange={(value) => setCell(index, column.key, value)}
                />
              </div>
            )
          })}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Remove ${control.label.toLowerCase()} ${index + 1}`}
            onClick={() => onChange(rows.filter((_, at) => at !== index))}
          >
            Remove
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...rows, emptyRow(control)])}>
          Add to {control.label.toLowerCase()}
        </Button>
      </div>
    </fieldset>
  )
}

/** Text values with add and remove, such as what a person can be asked about. */
function ListInput({
  control,
  items,
  problems,
  onChange,
}: {
  readonly control: ListControl
  readonly items: readonly string[]
  readonly problems: FieldProblems
  readonly onChange: (items: readonly string[]) => void
}) {
  const full = control.maxItems !== null && items.length >= control.maxItems

  return (
    <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium text-ink">{labelText(control)}</legend>
      {control.description === null ? null : <p className="text-sm text-ink-muted">{control.description}</p>}
      <Problems id={`problem-${control.key}`} messages={problems[control.key]} />
      {items.length === 0 ? <p className="text-sm text-ink-muted">None yet.</p> : null}
      {items.map((item, index) => {
        const path = `${control.key}.${index}`
        const messages = problems[path]
        const invalid = messages !== undefined && messages.length > 0

        return (
          // Values have no id of their own; their position is their identity while the form is open.
          <div key={index} className="flex flex-col gap-1">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  aria-label={`${control.label} ${index + 1}`}
                  value={item}
                  {...(control.itemMaxLength === null ? {} : { maxLength: control.itemMaxLength })}
                  onChange={(event) => onChange(items.map((current, at) => (at === index ? event.target.value : current)))}
                  {...(invalid ? { 'aria-invalid': true, 'aria-describedby': `problem-${path}` } : {})}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove ${control.label.toLowerCase()} ${index + 1}`}
                onClick={() => onChange(items.filter((_, at) => at !== index))}
              >
                Remove
              </Button>
            </div>
            <Problems id={`problem-${path}`} messages={messages} />
          </div>
        )
      })}
      <div>
        <Button type="button" variant="secondary" size="sm" disabled={full} onClick={() => onChange([...items, ''])}>
          Add to {control.label.toLowerCase()}
        </Button>
        {full ? <span className="ml-2 text-sm text-ink-muted">At most {control.maxItems}.</span> : null}
      </div>
    </fieldset>
  )
}

/**
 * A tick box for each current contracting entity. An archived entry, or a
 * key the list no longer holds, shows only when the record held it when the
 * form opened or holds it now, so saving does not drop it by accident
 * (ADR-0025). "Now" covers a newer version loaded into the open form.
 */
function ContractingEntitiesInput({
  control,
  keys,
  problems,
  onChange,
}: {
  readonly control: ContractingEntitiesControl
  readonly keys: readonly string[]
  readonly problems: FieldProblems
  readonly onChange: (keys: readonly string[]) => void
}) {
  // What the record held when the form opened. Unticking one keeps it on offer.
  const [held] = useState<ReadonlySet<string>>(() => new Set(keys))
  const offered = new Set([...held, ...keys])
  const listed = new Set(control.entities.map((entity) => entity.key))
  const options = [
    ...control.entities
      .filter((entity) => !entity.archived || offered.has(entity.key))
      .map((entity) => ({ key: entity.key, name: entity.name, archived: entity.archived, unknown: false })),
    ...[...offered].filter((key) => !listed.has(key)).map((key) => ({ key, name: key, archived: false, unknown: true })),
  ]
  const chosen = new Set(keys)
  const toggle = (key: string, on: boolean): void => onChange(on ? [...keys.filter((current) => current !== key), key] : keys.filter((current) => current !== key))
  // The server names an entry by its place in the list sent, so say which one.
  const indexProblems = keys.flatMap((key, index) => (problems[`${control.key}.${index}`] ?? []).map((message) => `${contractingEntityName(control.entities, key)}: ${message}`))
  const messages = [...(problems[control.key] ?? []), ...indexProblems]

  return (
    <fieldset
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      {...(messages.length > 0 ? { 'aria-invalid': true, 'aria-describedby': `problem-${control.key}` } : {})}
    >
      <legend className="px-1 text-sm font-medium text-ink">{labelText(control)}</legend>
      {control.description === null ? null : <p className="text-sm text-ink-muted">{control.description}</p>}
      <Problems id={`problem-${control.key}`} messages={messages} />
      {options.length === 0 ? <p className="text-sm text-ink-muted">No contracting entities yet. A platform admin adds them on the Admin page.</p> : null}
      {options.map((option) => (
        <label key={option.key} className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" className="size-4 accent-accent" checked={chosen.has(option.key)} onChange={(event) => toggle(option.key, event.target.checked)} />
          {option.unknown ? `${option.key} (not in the list)` : option.archived ? `${option.name} (archived)` : option.name}
        </label>
      ))}
    </fieldset>
  )
}

/**
 * A choice of one current contracting entity (VEL-608). An archived entry, or
 * a key the list no longer holds, shows only when the record held it when the
 * form opened or holds it now, so saving does not change it by accident
 * (ADR-0025). "Now" covers a newer version loaded into the open form.
 */
function ContractingEntityInput({
  control,
  chosen,
  problems,
  onChange,
}: {
  readonly control: ContractingEntityControl
  readonly chosen: string
  readonly problems: FieldProblems
  readonly onChange: (key: string) => void
}) {
  // What the record held when the form opened. Choosing another keeps it on offer.
  const [held] = useState(chosen)
  const offered = new Set([held, chosen].filter((key) => key !== ''))
  const options = control.entities
    .filter((entity) => !entity.archived || offered.has(entity.key))
    .map((entity) => ({ key: entity.key, label: entity.archived ? `${entity.name} (archived)` : entity.name }))
  const unknown = [...offered].filter((key) => !control.entities.some((entity) => entity.key === key))
  const messages = problems[control.key]
  const invalid = messages !== undefined && messages.length > 0

  return (
    <div className="flex flex-col gap-1">
      <Label>
        {labelText(control)}
        <Select value={chosen} onChange={(event) => onChange(event.target.value)} {...(invalid ? { 'aria-invalid': true, 'aria-describedby': `problem-${control.key}` } : {})}>
          <option value="">{control.required ? 'Choose…' : 'None'}</option>
          {unknown.map((key) => (
            <option key={key} value={key}>{`${key} (not in the list)`}</option>
          ))}
          {options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </Select>
      </Label>
      <Problems id={`problem-${control.key}`} messages={messages} />
      {control.entities.length === 0 ? <span className="text-sm text-ink-muted">No contracting entities yet. A platform admin adds them on the Admin page.</span> : null}
      {control.description === null ? null : <span className="text-sm text-ink-muted">{control.description}</span>}
    </div>
  )
}

export function FieldInput({
  control,
  value,
  problems,
  candidates,
  onChange,
}: {
  readonly control: FieldControl
  readonly value: ControlValue | undefined
  /** Keyed by the path under `fields`, such as `documentationLinks.0.url`. */
  readonly problems: FieldProblems
  /** The Persons a Person picker offers: the owner candidates. */
  readonly candidates: readonly OwnerCandidate[]
  readonly onChange: (value: ControlValue) => void
}) {
  if (control.kind === 'unsupported') {
    return (
      <p role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger">
        Lumen cannot show the field “{control.label}”: it is {control.reason}. This form cannot be saved until the field is supported.
      </p>
    )
  }

  if (control.kind === 'rows') {
    return <RowsInput control={control} rows={rowsOf(value)} problems={problems} candidates={candidates} onChange={onChange} />
  }

  if (control.kind === 'contractingEntities') {
    return <ContractingEntitiesInput control={control} keys={itemsOf(value)} problems={problems} onChange={onChange} />
  }

  if (control.kind === 'contractingEntity') {
    return <ContractingEntityInput control={control} chosen={typeof value === 'string' ? value : ''} problems={problems} onChange={onChange} />
  }

  if (control.kind === 'list') {
    return <ListInput control={control} items={itemsOf(value)} problems={problems} onChange={onChange} />
  }

  return (
    <div className="flex flex-col gap-1">
      <ScalarInput
        control={control}
        value={typeof value === 'string' || typeof value === 'boolean' ? value : ''}
        problems={problems[control.key]}
        problemId={`problem-${control.key}`}
        candidates={candidates}
        onChange={onChange}
      />
      {control.description === null ? null : <span className="text-sm text-ink-muted">{control.description}</span>}
    </div>
  )
}
