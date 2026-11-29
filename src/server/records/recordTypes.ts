import { z } from 'zod'

import type { Classification } from './classification.ts'

/**
 * Record types (plan §5.1, ADR-0006). A type is declared in code: its typed
 * fields as a Zod schema, its statuses, its review interval, whether it has
 * a classification, whether it needs an owner, and the links it allows.
 * Adding a type is adding a definition to the registry. It needs no
 * migration, routes or MCP tools.
 *
 * The registry is the one source for validation, the OpenAPI document
 * (LIT-25) and the MCP tools `types_list` and `type_describe` (L2).
 */

/** A value JSON can hold. `fields` is stored as JSONB, so a type's fields must be made of these. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue | undefined }

/**
 * A record's typed fields, as a type's schema outputs them. `undefined`
 * stands for an optional field that is absent: JSON drops it on the way to
 * the database.
 */
export type RecordFields = { readonly [key: string]: JsonValue | undefined }

/** The type every record's owner must have (plan §4: owners are always Persons). */
export const PERSON_RECORD_TYPE = 'person'

/** A link a type allows (plan §5.4). Declared only: links are built in LIT-22. */
export interface RecordLinkDefinition {
  /** Such as `belongs_to` or `hosted_on`. */
  readonly kind: string
  /** The type at the other end. */
  readonly targetType: string
}

export interface RecordTypeDefinition {
  /** Lower-case letters and underscores, such as `vendor`. Stored in `record.type`. */
  readonly name: string
  /** The typed fields. Use `z.object`, with JSON values only: the registry refuses a schema JSON Schema cannot describe. */
  readonly fields: z.ZodType<RecordFields>
  /** Every status a record of this type may have. The caller always names one; there is no default. */
  readonly statuses: readonly [string, ...string[]]
  /** A new record's review date is this many calendar months after it is created. */
  readonly reviewIntervalMonths: number
  /** True: every record of this type has a classification, given on create. False: it never has one. */
  readonly hasClassification: boolean
  /**
   * With `hasClassification`: the one classification every record of this
   * type carries. Set when the kind of data fixes it, such as a Person's
   * personal information. Undefined: the caller chooses.
   */
  readonly fixedClassification?: Classification
  /** True: every record of this type has an owner, given on create and never removed. */
  readonly ownerRequired: boolean
  readonly links: readonly RecordLinkDefinition[]
}

/** What `types_list` shows for a type, without its fields. */
export interface RecordTypeSummary {
  readonly name: string
  readonly statuses: readonly string[]
  readonly reviewIntervalMonths: number
  readonly hasClassification: boolean
  /** The classification every record carries, or null when the caller chooses (or the type has none). */
  readonly fixedClassification: Classification | null
  readonly ownerRequired: boolean
  readonly links: readonly RecordLinkDefinition[]
}

/** What `type_describe` shows: the summary, and the JSON Schema of the fields a write must send. */
export interface RecordTypeDescription extends RecordTypeSummary {
  readonly fieldsSchema: z.core.JSONSchema.BaseSchema
}

export interface RecordTypeRegistry {
  /** In the order they were declared. */
  readonly types: readonly RecordTypeDefinition[]
  /** The type with this name, or null for a type the registry does not know. */
  readonly find: (name: string) => RecordTypeDefinition | null
}

/** Thrown when a definition is malformed: a bug in the code that declares it. */
export class InvalidRecordTypeError extends Error {
  override readonly name = 'InvalidRecordTypeError'
}

const TYPE_NAME = /^[a-z][a-z_]*$/u
const STATUS_NAME = /^[a-z][a-z_]*$/u

/** JSON Schema of what a write must send for this type's fields. Throws for a schema JSON Schema cannot describe. */
function fieldsJsonSchema(definition: RecordTypeDefinition): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(definition.fields, { io: 'input', unrepresentable: 'throw' })
}

function checkDefinition(definition: RecordTypeDefinition): void {
  const problem = (message: string) => new InvalidRecordTypeError(`Record type "${definition.name}": ${message}`)

  if (!TYPE_NAME.test(definition.name)) {
    throw problem('the name must be lower-case letters and underscores')
  }

  if (definition.statuses.length === 0 || new Set(definition.statuses).size !== definition.statuses.length) {
    throw problem('the statuses must be at least one, with no repeats')
  }

  if (!definition.statuses.every((status) => STATUS_NAME.test(status))) {
    throw problem('each status must be lower-case letters and underscores')
  }

  if (!Number.isInteger(definition.reviewIntervalMonths) || definition.reviewIntervalMonths < 1) {
    throw problem('the review interval must be a whole number of months, at least 1')
  }

  if (definition.fixedClassification !== undefined && !definition.hasClassification) {
    throw problem('a fixed classification needs a type that has a classification')
  }

  if (!definition.links.every((link) => TYPE_NAME.test(link.kind) && TYPE_NAME.test(link.targetType))) {
    throw problem('each link kind and target type must be lower-case letters and underscores')
  }

  try {
    fieldsJsonSchema(definition)
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error
    }

    throw new InvalidRecordTypeError(`Record type "${definition.name}": its fields schema cannot be described as JSON Schema`, {
      cause: error,
    })
  }
}

/**
 * Builds a registry from definitions, checking each one. Throws for a
 * malformed definition or a repeated name, so a bad type fails at start-up,
 * not on the first write.
 */
export function createRecordTypeRegistry(definitions: readonly RecordTypeDefinition[]): RecordTypeRegistry {
  const byName = new Map<string, RecordTypeDefinition>()

  for (const definition of definitions) {
    checkDefinition(definition)

    if (byName.has(definition.name)) {
      throw new InvalidRecordTypeError(`Record type "${definition.name}" is declared twice`)
    }

    byName.set(definition.name, definition)
  }

  return { types: [...definitions], find: (name) => byName.get(name) ?? null }
}

function summarise(definition: RecordTypeDefinition): RecordTypeSummary {
  return {
    name: definition.name,
    statuses: [...definition.statuses],
    reviewIntervalMonths: definition.reviewIntervalMonths,
    hasClassification: definition.hasClassification,
    fixedClassification: definition.fixedClassification ?? null,
    ownerRequired: definition.ownerRequired,
    links: definition.links.map((link) => ({ ...link })),
  }
}

/** Every type, for `types_list`. Pure. */
export function listRecordTypes(registry: RecordTypeRegistry): readonly RecordTypeSummary[] {
  return registry.types.map(summarise)
}

/** One type, with the JSON Schema of its fields, for `type_describe`. Null for a type the registry does not know. */
export function describeRecordType(registry: RecordTypeRegistry, name: string): RecordTypeDescription | null {
  const definition = registry.find(name)

  return definition === null ? null : { ...summarise(definition), fieldsSchema: fieldsJsonSchema(definition) }
}
