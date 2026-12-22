import { z } from 'zod'

import type { ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'
import type { Classification } from './classification.ts'
import { defaultRecordLayout, layoutProblem } from './recordLayout.ts'
import type { RecordLayout, RecordLayoutShape } from './recordLayout.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD, PERSON_PICKER_KEYWORD } from './fieldWidgets.ts'
import type { RecordIssue } from './recordRules.ts'
import { fieldSortKey, isBuiltInRecordSort } from './recordSorts.ts'
import type { RecordSort } from './recordSorts.ts'

/**
 * Record types (plan §5.1, ADR-0006). A type is declared in code: its typed
 * fields as a Zod schema, its statuses, its review interval, whether it has
 * a classification, whether it needs an owner, the links it allows, and
 * how its list sorts and which fields it shows (ADR-0010).
 * Adding a type is adding a definition to the registry. It needs no
 * migration, routes or MCP tools.
 *
 * The registry is the one source for validation, the links each type may
 * make, the OpenAPI document
 * (VEL-531) and the MCP tools `types_list` and `type_describe` (L2).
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

/**
 * A link a type allows (plan §5.4, ADR-0008): from a record of this type to
 * a record of `targetType`. The source type declares it, so the target type
 * needs no matching entry. Both ends show the link, each with its own label.
 */
export interface RecordLinkDefinition {
  /** Such as `belongs_to` or `hosted_on`. */
  readonly kind: string
  /** The type at the other end. */
  readonly targetType: string
  /** What the source record shows, such as "Works on". */
  readonly label: string
  /** What the target record shows, such as "People on it". */
  readonly inverseLabel: string
  /**
   * True: a record makes at most one link of this kind to a record of the
   * target type, such as a Contract "For" one Vendor (VEL-608). The link
   * service refuses a second as `link_limit_reached`. Left out: no limit.
   */
  readonly single?: boolean
}

/**
 * An external reference a type allows (VEL-557, ADR-0026): a record of this
 * type may point at items of `objectType` in the outside system `provider`.
 * The registry checks both against the providers it is built with.
 */
export interface RecordExternalRefDefinition {
  /** A provider's name, such as `kelpie`. */
  readonly provider: string
  /** One of the provider's object types, such as `company`. */
  readonly objectType: string
  /** What the record shows for references of this kind, such as "Kelpie company". */
  readonly label: string
  /**
   * The most references of this kind one record may hold, from 1 to
   * EXTERNAL_REFS_PER_RECORD_MAX (VEL-559). A Vendor holds one Kelpie company.
   * Left out: the record-wide limit alone.
   */
  readonly limit?: number
}

/** An external reference a type allows, as the types API shows it: with its provider's and object type's names. */
export interface RecordExternalRefSummary extends RecordExternalRefDefinition {
  readonly providerDisplayName: string
  readonly objectTypeDisplayName: string
  /** True when the provider can search for items, so a person can pick one by name (VEL-558). */
  readonly searchable: boolean
  /** True when the provider can list the people at items of this kind (VEL-559). */
  readonly contacts: boolean
}

/** The most external references one record may carry. */
export const EXTERNAL_REFS_PER_RECORD_MAX = 20

/**
 * The kind of the owner link. Owners are stored in `record.owner_id` and
 * shown as links derived from it (ADR-0008), so no type may declare it.
 */
export const OWNED_BY_LINK_KIND = 'owned_by'

/** The longest label a link may show. */
const LINK_LABEL_MAX_CHARACTERS = 100

/** The longest description a type may have. Agents read it on every tool list, so it stays short. */
export const TYPE_DESCRIPTION_MAX_CHARACTERS = 300

export interface RecordTypeDefinition {
  /** Lower-case letters and underscores, such as `vendor`. Stored in `record.type`. */
  readonly name: string
  /**
   * What a record of this type is, in one or two short sentences. Agents
   * choose a type from it, through `types_list` and the MCP tool
   * descriptions, so it must say what belongs here and what does not.
   */
  readonly description: string
  /** The typed fields. Use `z.object`, with JSON values only: the registry refuses a schema JSON Schema cannot describe. */
  readonly fields: z.ZodType<RecordFields>
  /** Every status a record of this type may have. The caller always names one; there is no default. */
  readonly statuses: readonly [string, ...string[]]
  /**
   * A new record's review date is this many calendar months after it is
   * created, unless `reviewIntervalField` gives the record its own interval.
   */
  readonly reviewIntervalMonths: number
  /**
   * A top-level whole-number field that holds a record's own review
   * interval in months, such as a Control's "review every" (decision 127).
   * When a record sets it, a new record's review date is that many months
   * after it is created; when it does not, `reviewIntervalMonths`. Changing
   * the field later does not move the review date. Left out: every record
   * uses `reviewIntervalMonths`.
   */
  readonly reviewIntervalField?: string
  /**
   * A rule that needs the status and the fields together, such as a reason
   * required for one status (decision 129). It runs on every create, update
   * and revert, after the fields pass the schema, against the status and
   * fields the record will have after the change. `today` is the service's
   * UTC calendar date, `YYYY-MM-DD`. Each issue refuses the write as
   * `invalid_fields`; give paths such as `fields.reason`. Pure. Left out: no
   * such rule.
   */
  readonly checkRecord?: (record: RecordUnderCheck, today: string) => readonly RecordIssue[]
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
  /**
   * Top-level date fields a list of this type may be sorted on, as
   * `field:<key>` (ADR-0010). Left out: none.
   */
  readonly sortableDateFields?: readonly string[]
  /** The order a list of this type opens in. A field sort must name one of `sortableDateFields`. Left out: `updated`. */
  readonly defaultSort?: RecordSort
  /**
   * Top-level fields a list of this type shows as columns, in this order: a
   * single value, or a list of text values. Left out: none.
   */
  readonly listColumns?: readonly string[]
  /**
   * Statuses a list of this type leaves out unless asked, such as an ended
   * vendor (decision 46). A filter on the status, or `includeHidden`, shows
   * them. Left out: none.
   */
  readonly hiddenStatuses?: readonly string[]
  /**
   * Statuses only editors and owners of the record's workspace see, such as
   * a draft handbook page (ADR-0011). To a viewer, a record in one of them
   * is out of reach on every read, exactly like a record in a workspace they
   * cannot reach. Left out: none.
   */
  readonly editorOnlyStatuses?: readonly string[]
  /** True: the markdown body must hold something besides spaces. Left out: it may be empty. */
  readonly bodyRequired?: boolean
  /**
   * False: records of this type take no attachments, so no file is uploaded
   * to one (VEL-530, ADR-0023). Person sets it, since files about a person
   * invite HR data, which Lumen never holds. Left out: they take attachments.
   */
  readonly acceptsAttachments?: boolean
  /**
   * The kinds of outside item a record of this type may point at (VEL-557,
   * ADR-0026), such as a Kelpie company. Left out: none.
   */
  readonly externalRefs?: readonly RecordExternalRefDefinition[]
  /**
   * Where each item of the record page and the create and edit form goes
   * (VEL-649): sections of one to three columns. It must place every item
   * the type has exactly once: the envelope items, the body, the record
   * page's panels and each top-level field as `field:<key>`. Left out: the
   * default layout, one column in the order the screens have always used.
   * It may also place panels of the instance's own, as `panel:<key>` (ADR-0034).
   */
  readonly layout?: RecordLayout
}

/** What `checkRecord` sees of a record: its status and its fields, as they will be after the change. */
export interface RecordUnderCheck {
  readonly status: string
  readonly fields: RecordFields
}

/** What `types_list` shows for a type, without its fields. */
export interface RecordTypeSummary {
  readonly name: string
  readonly description: string
  readonly statuses: readonly string[]
  readonly reviewIntervalMonths: number
  /** The field that holds a record's own review interval in months, or null when every record uses `reviewIntervalMonths`. */
  readonly reviewIntervalField: string | null
  readonly hasClassification: boolean
  /** The classification every record carries, or null when the caller chooses (or the type has none). */
  readonly fixedClassification: Classification | null
  readonly ownerRequired: boolean
  readonly links: readonly RecordLinkDefinition[]
  readonly sortableDateFields: readonly string[]
  readonly defaultSort: RecordSort
  readonly listColumns: readonly string[]
  readonly hiddenStatuses: readonly string[]
  readonly editorOnlyStatuses: readonly string[]
  readonly bodyRequired: boolean
  readonly acceptsAttachments: boolean
  readonly externalRefs: readonly RecordExternalRefSummary[]
  /** The declared layout, or the default one, so the screens never handle a missing layout (VEL-649). */
  readonly layout: RecordLayout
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
  /** The external reference providers the types were checked against (ADR-0026). */
  readonly providers: readonly ExternalRefProviderDeclaration[]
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

/** A label a person reads: not blank, no space at either end, and short enough to show beside a record. */
function isLinkLabel(label: string): boolean {
  return label.trim() === label && label.length > 0 && label.length <= LINK_LABEL_MAX_CHARACTERS
}

function checkLinks(links: readonly RecordLinkDefinition[], problem: (message: string) => InvalidRecordTypeError): void {
  if (!links.every((link) => TYPE_NAME.test(link.kind) && TYPE_NAME.test(link.targetType))) {
    throw problem('each link kind and target type must be lower-case letters and underscores')
  }

  if (links.some((link) => link.kind === OWNED_BY_LINK_KIND)) {
    throw problem(`the link kind "${OWNED_BY_LINK_KIND}" comes from the owner, so no type may declare it`)
  }

  if (!links.every((link) => isLinkLabel(link.label) && isLinkLabel(link.inverseLabel))) {
    throw problem(`each link needs a label and an inverse label of 1 to ${LINK_LABEL_MAX_CHARACTERS} characters, with no space at either end`)
  }

  // One kind to one target type means one label each way, so a link reads one way only.
  if (new Set(links.map((link) => `${link.kind} ${link.targetType}`)).size !== links.length) {
    throw problem('each link kind may be declared once for each target type')
  }
}

const fieldsObjectSchema = z.object({ properties: z.record(z.string(), z.unknown()).optional() })
const fieldPropertySchema = z.object({ type: z.string().optional(), format: z.string().optional(), items: z.unknown().optional() })
const textItemsSchema = z.object({ type: z.literal('string') })

/** JSON Schema types a list column can show as one value. */
const COLUMN_FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'integer', 'boolean'])

/** True for a field a list column can show: one value, or a list of text values. */
function isColumnField(field: z.infer<typeof fieldPropertySchema> | undefined): boolean {
  if (field?.type === 'array') {
    return textItemsSchema.safeParse(field.items).success
  }

  return field?.type !== undefined && COLUMN_FIELD_TYPES.has(field.type)
}

/** The JSON Schema of each top-level field, by name. */
function topLevelFields(schema: z.core.JSONSchema.BaseSchema): ReadonlyMap<string, z.infer<typeof fieldPropertySchema>> {
  const properties = fieldsObjectSchema.parse(schema).properties ?? {}
  const fields = new Map<string, z.infer<typeof fieldPropertySchema>>()

  for (const [key, raw] of Object.entries(properties)) {
    const parsed = fieldPropertySchema.safeParse(raw)

    if (parsed.success) {
      fields.set(key, parsed.data)
    }
  }

  return fields
}

/**
 * The paths in a JSON Schema that carry a hint keyword, such as
 * `properties.reviewer` or `properties.rows.items.properties.who`. Pure.
 */
function keywordPaths(node: unknown, path: string, keyword: string): readonly string[] {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) => keywordPaths(child, `${path}.${index}`, keyword))
  }

  if (typeof node !== 'object' || node === null) {
    return []
  }

  return Object.entries(node).flatMap(([key, child]) => (key === keyword ? [path] : keywordPaths(child, path === '' ? key : `${path}.${key}`, keyword)))
}

/**
 * A top-level field that holds contracting entity keys (ADR-0025): a list of
 * them, or one key (VEL-608).
 */
export interface ContractingEntityField {
  readonly key: string
  /** True for a list of keys, false for a single key. */
  readonly list: boolean
}

/**
 * The top-level fields a fields schema marks as holding contracting entity
 * keys: a list field whose text items carry the hint, or a text field that
 * carries it itself. A hint anywhere else is left out; the registry refuses
 * it. Pure.
 */
export function contractingEntityFieldsOf(schema: z.core.JSONSchema.BaseSchema): readonly ContractingEntityField[] {
  const fields = topLevelFields(schema)

  return keywordPaths(schema, '', CONTRACTING_ENTITY_PICKER_KEYWORD).flatMap((path): ContractingEntityField[] => {
    const listKey = /^properties\.([^.]+)\.items$/u.exec(path)?.[1]

    if (listKey !== undefined) {
      const field = fields.get(listKey)

      return field?.type === 'array' && textItemsSchema.safeParse(field.items).success ? [{ key: listKey, list: true }] : []
    }

    const singleKey = /^properties\.([^.]+)$/u.exec(path)?.[1]

    return singleKey !== undefined && fields.get(singleKey)?.type === 'string' ? [{ key: singleKey, list: false }] : []
  })
}

/** The contracting entity fields of a type. Definitions are fixed once declared, so each is worked out once. */
export function contractingEntityFields(definition: RecordTypeDefinition): readonly ContractingEntityField[] {
  const cached = contractingEntityFieldsByType.get(definition)

  if (cached !== undefined) {
    return cached
  }

  const fields = contractingEntityFieldsOf(fieldsJsonSchema(definition))

  contractingEntityFieldsByType.set(definition, fields)
  return fields
}

const contractingEntityFieldsByType = new WeakMap<RecordTypeDefinition, readonly ContractingEntityField[]>()

/**
 * Refuses the contracting entity hint anywhere but on the text items of a
 * top-level list field or on a top-level text field. The service checks only
 * those, and the generic form shows only those, so a hint anywhere else would
 * name an entry nothing checks or shows.
 */
function checkContractingEntityPickers(schema: z.core.JSONSchema.BaseSchema, problem: (message: string) => InvalidRecordTypeError): void {
  const paths = keywordPaths(schema, '', CONTRACTING_ENTITY_PICKER_KEYWORD)

  if (paths.length !== contractingEntityFieldsOf(schema).length) {
    throw problem(`a contracting entity picker must be on the text items of a top-level list field, or on a top-level text field: found at ${paths.join(', ')}`)
  }
}

/**
 * Refuses the Person picker hint anywhere but on a top-level text field.
 * The service checks a Person field, and a hard delete looks for one, only at
 * the top level, so a hint deeper down would name a Person nothing checks.
 */
function checkPersonPickers(schema: z.core.JSONSchema.BaseSchema, problem: (message: string) => InvalidRecordTypeError): void {
  const fields = topLevelFields(schema)

  for (const path of keywordPaths(schema, '', PERSON_PICKER_KEYWORD)) {
    const key = path.startsWith('properties.') ? path.slice('properties.'.length) : null

    if (key === null || key.includes('.') || fields.get(key)?.type !== 'string') {
      throw problem(`the Person picker at "${path}" must be on a top-level text field`)
    }
  }
}

/** Checks the sorts and list columns against the type's own fields. */
function checkListShape(
  definition: RecordTypeDefinition,
  schema: z.core.JSONSchema.BaseSchema,
  problem: (message: string) => InvalidRecordTypeError,
): void {
  const fields = topLevelFields(schema)
  const sortable = definition.sortableDateFields ?? []
  const columns = definition.listColumns ?? []

  if (new Set(sortable).size !== sortable.length || new Set(columns).size !== columns.length) {
    throw problem('the sortable date fields and the list columns may not repeat a field')
  }

  for (const key of sortable) {
    const field = fields.get(key)

    if (field?.type !== 'string' || field.format !== 'date') {
      throw problem(`"${key}" is sortable but is not a top-level date field`)
    }
  }

  for (const key of columns) {
    if (!isColumnField(fields.get(key))) {
      throw problem(`"${key}" is a list column but is not a top-level field with one value or a list of text values`)
    }
  }

  const sort = definition.defaultSort

  if (sort !== undefined && !isBuiltInRecordSort(sort)) {
    const key = fieldSortKey(sort)

    if (key === null || !sortable.includes(key)) {
      throw problem(`the default sort "${sort}" is not a built-in sort or one of the sortable date fields`)
    }
  }
}

/** The review interval field, when given, must be a top-level whole-number field of the type. */
function checkReviewIntervalField(
  definition: RecordTypeDefinition,
  schema: z.core.JSONSchema.BaseSchema,
  problem: (message: string) => InvalidRecordTypeError,
): void {
  const key = definition.reviewIntervalField

  if (key !== undefined && topLevelFields(schema).get(key)?.type !== 'integer') {
    throw problem(`the review interval field "${key}" is not a top-level whole-number field`)
  }
}

/**
 * Each declared external reference must name a provider the registry was
 * built with and one of its object types, once, with a label a person reads.
 */
function checkExternalRefs(
  definition: RecordTypeDefinition,
  providers: readonly ExternalRefProviderDeclaration[],
  problem: (message: string) => InvalidRecordTypeError,
): void {
  const declared = definition.externalRefs ?? []

  for (const reference of declared) {
    const provider = providers.find((candidate) => candidate.name === reference.provider)

    if (provider === undefined) {
      throw problem(`the external reference provider "${reference.provider}" is not registered`)
    }

    if (!provider.objectTypes.some((objectType) => objectType.name === reference.objectType)) {
      throw problem(`the provider "${reference.provider}" has no object type "${reference.objectType}"`)
    }

    if (!isLinkLabel(reference.label)) {
      throw problem(`each external reference needs a label of 1 to ${LINK_LABEL_MAX_CHARACTERS} characters, with no space at either end`)
    }

    if (reference.limit !== undefined && (!Number.isInteger(reference.limit) || reference.limit < 1 || reference.limit > EXTERNAL_REFS_PER_RECORD_MAX)) {
      throw problem(`the limit on external references of ${reference.provider} ${reference.objectType} must be a whole number from 1 to ${EXTERNAL_REFS_PER_RECORD_MAX}`)
    }
  }

  if (new Set(declared.map((reference) => `${reference.provider} ${reference.objectType}`)).size !== declared.length) {
    throw problem('each provider and object type may be declared once')
  }
}

/** Each hidden status must be one of the type's, once, and at least one status must stay in the list. */
function checkHiddenStatuses(definition: RecordTypeDefinition, problem: (message: string) => InvalidRecordTypeError): void {
  const hidden = definition.hiddenStatuses ?? []

  if (new Set(hidden).size !== hidden.length) {
    throw problem('the hidden statuses may not repeat a status')
  }

  if (!hidden.every((status) => definition.statuses.includes(status))) {
    throw problem('each hidden status must be one of the type’s statuses')
  }

  if (hidden.length === definition.statuses.length) {
    throw problem('at least one status must stay in the list')
  }
}

/** Each editor-only status must be one of the type's, once, and at least one status must stay visible to viewers. */
function checkEditorOnlyStatuses(definition: RecordTypeDefinition, problem: (message: string) => InvalidRecordTypeError): void {
  const editorOnly = definition.editorOnlyStatuses ?? []

  if (new Set(editorOnly).size !== editorOnly.length) {
    throw problem('the editor-only statuses may not repeat a status')
  }

  if (!editorOnly.every((status) => definition.statuses.includes(status))) {
    throw problem('each editor-only status must be one of the type’s statuses')
  }

  if (editorOnly.length === definition.statuses.length) {
    throw problem('at least one status must not be editor-only, or viewers could never see a record of this type')
  }
}

/** What a type's layout items depend on, read from the definition and its fields schema. Pure. */
function layoutShapeOf(definition: RecordTypeDefinition, schema: z.core.JSONSchema.BaseSchema): RecordLayoutShape {
  return {
    hasClassification: definition.hasClassification,
    hasExternalRefs: (definition.externalRefs ?? []).length > 0,
    isPerson: definition.name === PERSON_RECORD_TYPE,
    fieldKeys: Object.keys(fieldsObjectSchema.parse(schema).properties ?? {}),
  }
}

/** A declared layout must place each of the type's items once, in sections a screen can draw. */
function checkLayout(definition: RecordTypeDefinition, schema: z.core.JSONSchema.BaseSchema, problem: (message: string) => InvalidRecordTypeError): void {
  if (definition.layout === undefined) {
    return
  }

  const found = layoutProblem(definition.layout, layoutShapeOf(definition, schema))

  if (found !== null) {
    throw problem(`the layout ${found}`)
  }
}

/** The layout a type's screens follow: its own, or the default. Definitions are fixed once declared, so each is worked out once. */
function recordLayoutOf(definition: RecordTypeDefinition): RecordLayout {
  if (definition.layout !== undefined) {
    return definition.layout
  }

  const cached = defaultLayoutByType.get(definition)

  if (cached !== undefined) {
    return cached
  }

  const layout = defaultRecordLayout(layoutShapeOf(definition, fieldsJsonSchema(definition)))

  defaultLayoutByType.set(definition, layout)
  return layout
}

const defaultLayoutByType = new WeakMap<RecordTypeDefinition, RecordLayout>()

function checkDefinition(definition: RecordTypeDefinition, providers: readonly ExternalRefProviderDeclaration[]): void {
  const problem = (message: string) => new InvalidRecordTypeError(`Record type "${definition.name}": ${message}`)

  if (!TYPE_NAME.test(definition.name)) {
    throw problem('the name must be lower-case letters and underscores')
  }

  const { description } = definition

  if (description.trim() !== description || description.length === 0 || description.length > TYPE_DESCRIPTION_MAX_CHARACTERS) {
    throw problem(`the description must be 1 to ${TYPE_DESCRIPTION_MAX_CHARACTERS} characters, with no space at either end`)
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

  checkLinks(definition.links, problem)
  checkExternalRefs(definition, providers, problem)
  checkHiddenStatuses(definition, problem)
  checkEditorOnlyStatuses(definition, problem)

  let schema: z.core.JSONSchema.BaseSchema

  try {
    schema = fieldsJsonSchema(definition)
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error
    }

    throw new InvalidRecordTypeError(`Record type "${definition.name}": its fields schema cannot be described as JSON Schema`, {
      cause: error,
    })
  }

  checkListShape(definition, schema, problem)
  checkReviewIntervalField(definition, schema, problem)
  checkPersonPickers(schema, problem)
  checkContractingEntityPickers(schema, problem)
  checkLayout(definition, schema, problem)
}

/**
 * Refuses a link a type allows only once (`single`) to a type with
 * editor-only statuses. The link service counts every link of the kind,
 * hidden far ends included, so a refusal there could tell a viewer that a
 * record hidden from them exists (ADR-0011).
 */
function singleLinkProblems(definitions: readonly RecordTypeDefinition[], byName: ReadonlyMap<string, RecordTypeDefinition>): readonly InvalidRecordTypeError[] {
  return definitions.flatMap((definition) =>
    definition.links
      .filter((link) => link.single === true && (byName.get(link.targetType)?.editorOnlyStatuses ?? []).length > 0)
      .map(
        (link) =>
          new InvalidRecordTypeError(
            `Record type "${definition.name}": the link "${link.kind}" to "${link.targetType}" is single, but "${link.targetType}" has statuses only editors see`,
          ),
      ),
  )
}

/** The first problem of each definition, then the problems between definitions. */
function findProblems(definitions: readonly RecordTypeDefinition[], providers: readonly ExternalRefProviderDeclaration[]): readonly InvalidRecordTypeError[] {
  const problems: InvalidRecordTypeError[] = []
  const byName = new Map<string, RecordTypeDefinition>()

  for (const definition of definitions) {
    try {
      checkDefinition(definition, providers)
    } catch (error: unknown) {
      if (!(error instanceof InvalidRecordTypeError)) {
        throw error
      }

      problems.push(error)
    }

    if (byName.has(definition.name)) {
      problems.push(new InvalidRecordTypeError(`Record type "${definition.name}" is declared twice`))
    }

    byName.set(definition.name, definition)
  }

  return [...problems, ...singleLinkProblems(definitions, byName)]
}

/** What is wrong with a list of definitions, one message per bad definition. Empty when a registry can be built from it. */
export function recordTypeProblems(definitions: readonly RecordTypeDefinition[], providers: readonly ExternalRefProviderDeclaration[]): readonly string[] {
  return findProblems(definitions, providers).map((problem) => problem.message)
}

/**
 * Builds a registry from definitions, checking each one against the
 * external reference providers given. Throws for a malformed definition or a
 * repeated name, so a bad type fails at start-up, not on the first write.
 */
export function createRecordTypeRegistry(
  definitions: readonly RecordTypeDefinition[],
  providers: readonly ExternalRefProviderDeclaration[] = [],
): RecordTypeRegistry {
  const [problem] = findProblems(definitions, providers)

  if (problem !== undefined) {
    throw problem
  }

  const byName = new Map(definitions.map((definition) => [definition.name, definition]))

  return { types: [...definitions], find: (name) => byName.get(name) ?? null, providers: [...providers] }
}

/** True when records of the type take attachments: unless the type says they do not. Pure. */
export function acceptsAttachments(definition: RecordTypeDefinition): boolean {
  return definition.acceptsAttachments !== false
}

/** A type's declared external references, with their provider's and object type's names. The registry checked both exist. Pure. */
export function externalRefSummaries(registry: RecordTypeRegistry, definition: RecordTypeDefinition): readonly RecordExternalRefSummary[] {
  return (definition.externalRefs ?? []).map((reference) => {
    const provider = registry.providers.find((candidate) => candidate.name === reference.provider)
    const objectType = provider?.objectTypes.find((candidate) => candidate.name === reference.objectType)

    if (provider === undefined || objectType === undefined) {
      throw new InvalidRecordTypeError(`Record type "${definition.name}": the external reference ${reference.provider} ${reference.objectType} is not registered`)
    }

    return {
      ...reference,
      providerDisplayName: provider.displayName,
      objectTypeDisplayName: objectType.displayName,
      searchable: provider.searchable,
      contacts: objectType.contacts === true,
    }
  })
}

function summarise(registry: RecordTypeRegistry, definition: RecordTypeDefinition): RecordTypeSummary {
  return {
    name: definition.name,
    description: definition.description,
    statuses: [...definition.statuses],
    reviewIntervalMonths: definition.reviewIntervalMonths,
    reviewIntervalField: definition.reviewIntervalField ?? null,
    hasClassification: definition.hasClassification,
    fixedClassification: definition.fixedClassification ?? null,
    ownerRequired: definition.ownerRequired,
    links: definition.links.map((link) => ({ ...link })),
    sortableDateFields: [...(definition.sortableDateFields ?? [])],
    defaultSort: definition.defaultSort ?? 'updated',
    listColumns: [...(definition.listColumns ?? [])],
    hiddenStatuses: [...(definition.hiddenStatuses ?? [])],
    editorOnlyStatuses: [...(definition.editorOnlyStatuses ?? [])],
    bodyRequired: definition.bodyRequired ?? false,
    acceptsAttachments: acceptsAttachments(definition),
    externalRefs: externalRefSummaries(registry, definition),
    layout: recordLayoutOf(definition),
  }
}

/** A type and one of its editor-only statuses. */
export interface EditorOnlyStatus {
  readonly type: string
  readonly status: string
}

/** Every type's editor-only statuses, for the workspace scope to keep from viewers (ADR-0011). Pure. */
export function editorOnlyStatusesOf(registry: RecordTypeRegistry): readonly EditorOnlyStatus[] {
  return registry.types.flatMap((definition) => (definition.editorOnlyStatuses ?? []).map((status) => ({ type: definition.name, status })))
}

/** Every type, for `types_list`. Pure. */
export function listRecordTypes(registry: RecordTypeRegistry): readonly RecordTypeSummary[] {
  return registry.types.map((definition) => summarise(registry, definition))
}

/** One type, with the JSON Schema of its fields, for `type_describe`. Null for a type the registry does not know. */
export function describeRecordType(registry: RecordTypeRegistry, name: string): RecordTypeDescription | null {
  const definition = registry.find(name)

  return definition === null ? null : { ...summarise(registry, definition), fieldsSchema: fieldsJsonSchema(definition) }
}
