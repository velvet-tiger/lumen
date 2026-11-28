import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { emptyRow, humanise } from './fieldControls.ts'
import type { ControlValue, FieldControl, ScalarControl, ScalarValue } from './fieldControls.ts'

/**
 * Inputs for a type's fields, generated from its controls. Each control's
 * kind decides the input: a text box, a text area, a picker, a date, a
 * number, a tick box, or rows with add and remove. Nothing here knows a type.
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

function ScalarControlInput({ control, name, value, problems, problemId, onChange }: ScalarInputProps) {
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
type Rows = readonly Readonly<Record<string, ScalarValue>>[]

function RowsInput({
  control,
  rows,
  problems,
  onChange,
}: {
  readonly control: RowsControl
  readonly rows: Rows
  readonly problems: FieldProblems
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

export function FieldInput({
  control,
  value,
  problems,
  onChange,
}: {
  readonly control: FieldControl
  readonly value: ControlValue | undefined
  /** Keyed by the path under `fields`, such as `documentationLinks.0.url`. */
  readonly problems: FieldProblems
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
    return <RowsInput control={control} rows={Array.isArray(value) ? value : []} problems={problems} onChange={onChange} />
  }

  return (
    <div className="flex flex-col gap-1">
      <ScalarInput
        control={control}
        value={typeof value === 'string' || typeof value === 'boolean' ? value : ''}
        problems={problems[control.key]}
        problemId={`problem-${control.key}`}
        onChange={onChange}
      />
      {control.description === null ? null : <span className="text-sm text-ink-muted">{control.description}</span>}
    </div>
  )
}
