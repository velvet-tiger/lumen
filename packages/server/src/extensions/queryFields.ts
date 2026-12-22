import { z } from 'zod'

/**
 * How core reads an operation's inputs from a query string or a path, where
 * everything is text (VEL-762, ADR-0033). The JSON Schema of the field says
 * what a caller sends, whatever Zod wraps around it.
 */
export interface QueryField {
  readonly type: 'string' | 'number' | 'boolean'
  /** True for a list: each repeat of the parameter is one item. */
  readonly many: boolean
}

const scalarSchema = z.looseObject({ type: z.enum(['string', 'number', 'integer', 'boolean']) }).transform(({ type }) => (type === 'integer' ? 'number' : type))
const listSchema = z.looseObject({ type: z.literal('array'), items: scalarSchema })

/** Null for a field a query string cannot hold, such as an object. Throws for one with no JSON Schema. Pure. */
export function queryFieldOf(field: z.core.$ZodType): QueryField | null {
  const described = z.toJSONSchema(field, { io: 'input' })
  const scalar = scalarSchema.safeParse(described)

  if (scalar.success) {
    return { type: scalar.data, many: false }
  }

  const list = listSchema.safeParse(described)

  return list.success ? { type: list.data.items, many: true } : null
}

const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/u

/** Text that is not a number or a boolean stays text, so the field's own schema refuses it. */
function readText(type: QueryField['type'], text: string): string | number | boolean {
  if (type === 'number' && DECIMAL.test(text)) {
    return Number(text)
  }

  return type === 'boolean' && (text === 'true' || text === 'false') ? text === 'true' : text
}

/** One parameter's value, or null when it repeats and the field takes one value. Pure. */
export function readQueryValues(field: QueryField, values: readonly string[]): { readonly value: unknown } | null {
  const read = values.map((text) => readText(field.type, text))

  if (field.many) {
    return { value: read }
  }

  return read.length === 1 ? { value: read[0] } : null
}
