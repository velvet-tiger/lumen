import { z } from 'zod'

/**
 * Turns a type's fields, as the JSON Schema `type_describe` gives, into the
 * controls a generic form shows. No type is named here: a new type with the
 * same kinds of field needs no UI code.
 *
 * A shape this cannot show becomes an `unsupported` control. The form shows
 * it as an error and will not save, so a field is never dropped without a
 * word.
 */

/** Set by a type on a string field to show it as several lines (`src/server/records/fieldWidgets.ts`). */
const MULTILINE_KEYWORD = 'x-lumen-multiline'

interface ControlBase {
  /** The field's name in `fields`. */
  readonly key: string
  readonly label: string
  readonly description: string | null
  readonly required: boolean
}

/** A control that holds one value. */
export type ScalarControl =
  | (ControlBase & { readonly kind: 'text'; readonly inputType: 'text' | 'email' | 'url'; readonly maxLength: number | null })
  | (ControlBase & { readonly kind: 'multiline'; readonly maxLength: number | null })
  | (ControlBase & { readonly kind: 'select'; readonly options: readonly string[] })
  | (ControlBase & { readonly kind: 'date' })
  | (ControlBase & { readonly kind: 'number'; readonly integer: boolean })
  | (ControlBase & { readonly kind: 'boolean' })

export type FieldControl =
  | ScalarControl
  /** A list of objects, such as links with a label and an address. Each row has the same columns. */
  | (ControlBase & { readonly kind: 'rows'; readonly columns: readonly ScalarControl[] })
  | (ControlBase & { readonly kind: 'unsupported'; readonly reason: string })

/** The value a control holds while the form is open. Numbers and dates are held as the text typed. */
export type ScalarValue = string | boolean
export type ControlValue = ScalarValue | readonly Readonly<Record<string, ScalarValue>>[]
export type FieldValues = Readonly<Record<string, ControlValue>>

const propertySchema = z.looseObject({
  type: z.string().optional(),
  enum: z.array(z.string()).optional(),
  format: z.string().optional(),
  maxLength: z.number().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  [MULTILINE_KEYWORD]: z.boolean().optional(),
  items: z.unknown().optional(),
})

const objectSchema = z.looseObject({
  type: z.literal('object'),
  properties: z.record(z.string(), z.unknown()).optional(),
  required: z.array(z.string()).optional(),
})

type Property = z.infer<typeof propertySchema>

const cellsSchema = z.record(z.string(), z.unknown())

/** `documentationLinks` reads as "Documentation links". For a field with no title. */
export function humanise(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/_/gu, ' ')
    .toLowerCase()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

function base(key: string, property: Property, required: boolean): ControlBase {
  return { key, label: property.title ?? humanise(key), description: property.description ?? null, required }
}

function unsupported(key: string, property: Property | null, required: boolean, reason: string): FieldControl {
  return { key, label: property?.title ?? humanise(key), description: null, required, kind: 'unsupported', reason }
}

function scalarControl(key: string, property: Property, required: boolean): ScalarControl | null {
  const common = base(key, property, required)

  switch (property.type) {
    case 'string':
      if (property.enum !== undefined) {
        return { ...common, kind: 'select', options: property.enum }
      }

      if (property.format === 'date') {
        return { ...common, kind: 'date' }
      }

      if (property[MULTILINE_KEYWORD] === true) {
        return { ...common, kind: 'multiline', maxLength: property.maxLength ?? null }
      }

      return {
        ...common,
        kind: 'text',
        inputType: property.format === 'email' ? 'email' : property.format === 'uri' ? 'url' : 'text',
        maxLength: property.maxLength ?? null,
      }
    case 'integer':
    case 'number':
      return { ...common, kind: 'number', integer: property.type === 'integer' }
    case 'boolean':
      return { ...common, kind: 'boolean' }
    default:
      return null
  }
}

function rowsControl(key: string, property: Property, required: boolean): FieldControl {
  const items = objectSchema.safeParse(property.items)

  if (!items.success) {
    return unsupported(key, property, required, 'a list of anything but objects')
  }

  const columns: ScalarControl[] = []

  for (const [column, raw] of Object.entries(items.data.properties ?? {})) {
    const columnProperty = propertySchema.safeParse(raw)
    const control = columnProperty.success ? scalarControl(column, columnProperty.data, items.data.required?.includes(column) ?? false) : null

    if (control === null) {
      return unsupported(key, property, required, `a list whose "${column}" is not a single value`)
    }

    columns.push(control)
  }

  return columns.length === 0 ? unsupported(key, property, required, 'a list of empty objects') : { ...base(key, property, required), kind: 'rows', columns }
}

function controlFor(key: string, raw: unknown, required: boolean): FieldControl {
  const property = propertySchema.safeParse(raw)

  if (!property.success) {
    return unsupported(key, null, required, 'a schema that is not an object')
  }

  if (property.data.type === 'array') {
    return rowsControl(key, property.data, required)
  }

  return scalarControl(key, property.data, required) ?? unsupported(key, property.data, required, `a field of type "${property.data.type ?? 'unknown'}"`)
}

/** Every field of a type, as controls, in the order the schema declares them. A root that is not an object gives one unsupported control. */
export function fieldControls(fieldsSchema: Readonly<Record<string, unknown>>): readonly FieldControl[] {
  const root = objectSchema.safeParse(fieldsSchema)

  if (!root.success) {
    return [unsupported('fields', null, true, 'fields that are not an object')]
  }

  const required = new Set(root.data.required ?? [])

  return Object.entries(root.data.properties ?? {}).map(([key, raw]) => controlFor(key, raw, required.has(key)))
}

/** A control's value from a stored value. Anything of the wrong kind starts empty. */
function scalarValue(control: ScalarControl, stored: unknown): ScalarValue {
  if (control.kind === 'boolean') {
    return stored === true
  }

  if (typeof stored === 'string') {
    return stored
  }

  return typeof stored === 'number' ? String(stored) : ''
}

/** The form's values for stored `fields`. */
export function valuesFromFields(controls: readonly FieldControl[], fields: Readonly<Record<string, unknown>>): FieldValues {
  const values: Record<string, ControlValue> = {}

  for (const control of controls) {
    const stored = Object.hasOwn(fields, control.key) ? fields[control.key] : undefined

    if (control.kind === 'rows') {
      const rows = Array.isArray(stored) ? stored : []
      values[control.key] = rows.map((row: unknown) => {
        const parsed = cellsSchema.safeParse(row)
        const cells = parsed.success ? parsed.data : {}

        return Object.fromEntries(control.columns.map((column) => [column.key, scalarValue(column, Object.hasOwn(cells, column.key) ? cells[column.key] : undefined)]))
      })
    } else if (control.kind !== 'unsupported') {
      values[control.key] = scalarValue(control, stored)
    }
  }

  return values
}

/** An empty row for a rows control. */
export function emptyRow(control: RowsControl): Readonly<Record<string, ScalarValue>> {
  return Object.fromEntries(control.columns.map((column) => [column.key, column.kind === 'boolean' ? false : '']))
}

/**
 * A scalar value as the field stores it, or undefined to leave it out. An
 * empty optional value is left out, so the type's schema decides; an empty
 * required one is sent, so the server names the field. A number that is not
 * a number is sent as typed, for the same reason.
 */
function storedScalar(control: ScalarControl, value: ScalarValue | undefined): unknown {
  if (control.kind === 'boolean') {
    return value === true
  }

  const text = typeof value === 'string' ? value : ''

  if (text.trim() === '' && !control.required) {
    return undefined
  }

  if (control.kind === 'number' && text.trim() !== '') {
    const parsed = Number(text)

    return Number.isFinite(parsed) ? parsed : text
  }

  return text
}

type RowsControl = Extract<FieldControl, { kind: 'rows' }>

/** True for a row with nothing typed in it. A tick box alone does not count. */
function isEmptyRow(control: RowsControl, row: Readonly<Record<string, ScalarValue>>): boolean {
  return !control.columns.some((column) => column.kind !== 'boolean' && String(row[column.key] ?? '').trim() !== '')
}

/**
 * For each rows field, the form's index of each row a save sends, in order.
 * `fieldsFromValues` drops empty rows, so the server's row 0 can be the
 * form's row 1. Pure.
 */
export function sentRowIndexes(controls: readonly FieldControl[], values: FieldValues): Readonly<Record<string, readonly number[]>> {
  const indexes: Record<string, number[]> = {}

  for (const control of controls) {
    const value = values[control.key]

    if (control.kind === 'rows') {
      indexes[control.key] = (Array.isArray(value) ? value : []).flatMap((row, index) => (isEmptyRow(control, row) ? [] : [index]))
    }
  }

  return indexes
}

/**
 * The form's path for a path under `fields` the server named, such as
 * `links.0.url`: a row's index is moved to the form's index for it. Any
 * other path is unchanged. Pure.
 */
export function formFieldPath(path: string, rowIndexes: Readonly<Record<string, readonly number[]>>): string {
  const [key, index, ...rest] = path.split('.')

  if (key === undefined || index === undefined || !Object.hasOwn(rowIndexes, key) || !/^\d+$/u.test(index)) {
    return path
  }

  const formIndex = rowIndexes[key]?.[Number(index)]

  return formIndex === undefined ? path : [key, String(formIndex), ...rest].join('.')
}

/** The `fields` a save sends, from the form's values. A row left wholly empty is dropped. */
export function fieldsFromValues(controls: readonly FieldControl[], values: FieldValues): Readonly<Record<string, unknown>> {
  const fields: Record<string, unknown> = {}

  for (const control of controls) {
    const value = values[control.key]

    if (control.kind === 'unsupported') {
      continue
    }

    if (control.kind === 'rows') {
      const rows = (Array.isArray(value) ? value : [])
        .filter((row) => !isEmptyRow(control, row))
        .map((row) =>
          Object.fromEntries(
            control.columns.flatMap((column) => {
              const stored = storedScalar(column, row[column.key])

              return stored === undefined ? [] : [[column.key, stored]]
            }),
          ),
        )

      if (rows.length > 0 || control.required) {
        fields[control.key] = rows
      }

      continue
    }

    const stored = storedScalar(control, typeof value === 'string' || typeof value === 'boolean' ? value : undefined)

    if (stored !== undefined) {
      fields[control.key] = stored
    }
  }

  return fields
}

/** The controls a list can filter on: single-line text, a choice, or yes/no. The server accepts the same. */
export function filterableControls(controls: readonly FieldControl[]): readonly ScalarControl[] {
  return controls.filter(
    (control): control is ScalarControl => (control.kind === 'text' && control.inputType === 'text') || control.kind === 'select' || control.kind === 'boolean',
  )
}
