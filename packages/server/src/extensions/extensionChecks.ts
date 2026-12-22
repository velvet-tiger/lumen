import { is } from 'drizzle-orm'
import { toSnakeCase } from 'drizzle-orm/casing'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { z } from 'zod'

import * as coreSchema from '../db/schema/index.ts'
import type { ExtensionTable } from '../db/workspaceScope.ts'
import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import { firstRepeated, notSet } from '../instance/schemaRules.ts'
import { WORKSPACE_ID_ARGUMENT } from '../mcp/workspaceArgument.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { Extension, ExtensionOperation, WRITE_METHODS } from './extension.ts'
import type { ExtensionParts, OperationParts } from './extension.ts'
import { createExtensionCoreHandle } from './extensionCore.ts'
import type { ExtensionCoreHandle } from './extensionCore.ts'
import { queryFieldOf } from './queryFields.ts'
import type { QueryField } from './queryFields.ts'
import { isCoreRefusal, ROUTE_ERROR_CODES } from './refusals.ts'

/**
 * The start-up check of an instance's extensions (VEL-762, ADR-0033). It
 * reports every problem it finds, naming the extension and the operation, so a
 * person fixes them in one go.
 */

export interface CheckedOperation {
  readonly operation: OperationParts
  readonly toolName: string
  /** How to read each input a query string or the path can hold. */
  readonly queryFields: ReadonlyMap<string, QueryField>
}

export interface CheckedExtension {
  readonly namespace: string
  readonly tables: readonly ExtensionTable[]
  readonly operations: readonly CheckedOperation[]
  readonly handle: ExtensionCoreHandle
}

const NAMESPACE = /^[a-z][a-z0-9]{1,19}$/u
const SNAKE_CASE = /^[a-z][a-z0-9_]*$/u
const INPUT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/u
const PATH = /^(?:\/(?:[a-z0-9]+(?:-[a-z0-9]+)*|:[A-Za-z][A-Za-z0-9_]*))+$/u
const PATH_PARAMETER = /:([A-Za-z0-9_]+)/gu
export const TOOL_NAME_MAX_CHARACTERS = 64

/** `summary` and `sources` are how a REST write sends its provenance. `change_summary` is MCP's name for the first. */
const RESERVED_INPUTS: ReadonlySet<string> = new Set([WORKSPACE_ID_ARGUMENT, 'change_summary', 'summary', 'sources'])

const textValue = z.string({ error: notSet })

/** What an extension's own checks read. A value that is not one gets a message rather than a stack. */
const extensionShape = z.looseObject({ namespace: textValue, tables: z.array(z.unknown(), { error: notSet }) })

const operationShape = z.looseObject(
  {
    declared: z.strictObject(
      {
        name: textValue.regex(SNAKE_CASE, 'must be lower-case letters, digits and underscores'),
        access: z.enum(['read', 'write'], { error: "must be 'read' or 'write'" }),
        role: z.literal('owner', { error: "must be 'owner' or left out" }).optional(),
        route: z.strictObject({ method: z.enum(['GET', ...WRITE_METHODS]), path: textValue.regex(PATH, 'must be segments such as /shifts/:id') }, { error: notSet }),
        input: z.record(z.string(), z.custom<unknown>((value) => value instanceof z.ZodType, 'is not a Zod schema'), { error: notSet }),
        refusals: z.record(z.string(), z.number({ error: notSet })).optional(),
        tool: z.strictObject({ title: textValue.min(1, 'is empty'), description: textValue.min(1, 'is empty') }, { error: notSet }).optional(),
      },
      { error: notSet },
    ),
  },
)

function shapeProblems(error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => [issue.path.join('.'), issue.message].filter((part) => part !== '').join(' '))
}

const CORE_TABLE_NAMES: ReadonlySet<string> = new Set(
  Object.values(coreSchema).flatMap((value) => (is(value, PgTable) ? [getTableConfig(value).name] : [])),
)

/** The column's name in the database. Core's connection writes one with no name of its own in snake case. */
function databaseName({ keyAsName, name }: PgColumn): string {
  return keyAsName ? toSnakeCase(name) : name
}

/** What is wrong with one table. A table fit for use has its own rows, each in one workspace that exists. */
function tableProblems(table: unknown): readonly string[] {
  if (!is(table, PgTable)) {
    return ['tables holds a value that is not a Drizzle table']
  }

  const { name, columns, foreignKeys } = getTableConfig(table)

  if (CORE_TABLE_NAMES.has(name)) {
    return [`table "${name}" is core's. An extension reaches core's records through createServices`]
  }

  const column = 'workspaceId' in table ? columns.find((candidate) => candidate === table.workspaceId) : undefined
  const referencesWorkspace = foreignKeys.some((key) => {
    const { columns: from, foreignTable, foreignColumns } = key.reference()

    return from.length === 1 && from[0] === column && foreignTable === coreSchema.workspace && foreignColumns[0] === coreSchema.workspace.id
  })

  // A second property on workspace_id would let an update move a row to another workspace.
  const repeated = firstRepeated(columns.map(databaseName))

  return [
    ...(column?.notNull === true && referencesWorkspace ? [] : [`table "${name}" needs a NOT NULL workspaceId column that references workspace`]),
    ...(repeated === undefined ? [] : [`table "${name}" has two columns named "${repeated}"`]),
  ]
}

function pathParameters(path: string): readonly string[] {
  return [...path.matchAll(PATH_PARAMETER)].map((match) => match[1] ?? '')
}

interface InputReading {
  readonly fields: ReadonlyMap<string, QueryField>
  readonly problems: readonly string[]
}

/** How a query string or the path would hold each input, and the inputs that have no JSON Schema, which no client could be told about. */
function readInputs(input: z.ZodRawShape): InputReading {
  const fields = new Map<string, QueryField>()
  const problems: string[] = []

  for (const [name, schema] of Object.entries(input)) {
    if (!INPUT_NAME.test(name)) {
      problems.push(`input "${name}" must be letters, digits and underscores`)
    }

    if (RESERVED_INPUTS.has(name)) {
      problems.push(`input "${name}" is core's to add`)
    }

    try {
      const field = queryFieldOf(schema)

      if (field !== null) {
        fields.set(name, field)
      }
    } catch (error: unknown) {
      // Zod throws a plain Error for a type JSON has no word for, such as a date.
      problems.push(`input "${name}" cannot be described to a client: ${safeErrorMessage(error)}`)
    }
  }

  return { fields, problems }
}

function pathProblems({ route: { path }, input }: OperationParts['declared'], { fields }: InputReading): readonly string[] {
  const names = pathParameters(path)
  const repeated = firstRepeated(names)
  const problems = names.flatMap((name) => {
    if (name === 'slug') {
      return ['path parameter "slug" is the workspace\'s']
    }

    const field = fields.get(name)
    const isText = field?.type === 'string' && !field.many

    return Object.hasOwn(input, name) && isText ? [] : [`path parameter "${name}" is not a text input`]
  })

  return repeated === undefined ? problems : [...problems, `path parameter "${repeated}" is repeated`]
}

function routeProblems(declared: OperationParts['declared'], reading: InputReading): readonly string[] {
  const { access, route, input } = declared
  const isGet = route.method === 'GET'
  const mismatch = isGet === (access === 'read') ? [] : [`access '${access}' does not go with ${route.method}`]
  const unreadable = isGet
    ? Object.keys(input).flatMap((name) => (reading.fields.has(name) ? [] : [`input "${name}" cannot be read from a query string`]))
    : []

  return [...mismatch, ...pathProblems(declared, reading), ...unreadable]
}

function refusalProblems(refusals: Readonly<Record<string, number>> = {}): readonly string[] {
  const taken: ReadonlySet<string> = new Set(ROUTE_ERROR_CODES)

  return Object.entries(refusals).flatMap(([code, status]) => [
    ...(SNAKE_CASE.test(code) ? [] : [`refusal "${code}" must be lower-case letters, digits and underscores`]),
    ...(isCoreRefusal(code) || taken.has(code) ? [`refusal "${code}" is core's`] : []),
    ...(Number.isInteger(status) && status >= 400 && status <= 499 ? [] : [`refusal "${code}" needs a status from 400 to 499`]),
  ])
}

type OperationCheck = { readonly checked: CheckedOperation | null; readonly problems: readonly string[] }

function checkOperation(namespace: string, operation: OperationParts | null): OperationCheck {
  if (operation === null) {
    return { checked: null, problems: ['was not made with defineOperation'] }
  }

  const shape = operationShape.safeParse(operation)

  if (!shape.success) {
    return { checked: null, problems: shapeProblems(shape.error).map((problem) => problem.replace(/^declared\./u, '')) }
  }

  const { declared } = operation
  const toolName = `ext_${namespace}_${declared.name}`
  const reading = readInputs(declared.input)
  const problems = [
    ...reading.problems,
    ...routeProblems(declared, reading),
    ...refusalProblems(declared.refusals),
    ...(declared.role === 'owner' && declared.tool !== undefined ? ["role 'owner' does not go with a tool, because an API key or a connected app is never an owner"] : []),
    ...(toolName.length > TOOL_NAME_MAX_CHARACTERS ? [`the tool name ${toolName} is longer than ${TOOL_NAME_MAX_CHARACTERS} characters`] : []),
  ]

  return { checked: { operation, toolName, queryFields: reading.fields }, problems }
}

/** The name to give an operation in a message, before its shape is known to be right. */
function operationLabel(operation: unknown, index: number): string {
  const named = z.looseObject({ declared: z.looseObject({ name: z.string() }) }).safeParse(operation)

  return named.success ? `operation "${named.data.declared.name}"` : `operation ${index + 1}`
}

function repeatedProblems(operations: readonly CheckedOperation[]): readonly string[] {
  const name = firstRepeated(operations.map(({ operation }) => operation.declared.name))
  // A parameter's name does not tell two routes apart.
  const route = firstRepeated(operations.map(({ operation: { declared } }) => `${declared.route.method} ${declared.route.path.replace(PATH_PARAMETER, ':_')}`))

  return [
    ...(name === undefined ? [] : [`operation "${name}" is declared twice`]),
    ...(route === undefined ? [] : [`two operations have the route ${route}`]),
  ]
}

/** The extension's operations. Its own code runs here, so anything it throws becomes a message that names it. */
function buildOperations(extension: ExtensionParts, handle: ExtensionCoreHandle): readonly ExtensionOperation[] {
  try {
    const built = extension.build(handle.core)

    if (!Array.isArray(built)) {
      throw new InvalidInstanceError('operations did not return a list')
    }

    return built
  } catch (error: unknown) {
    const reason = error instanceof InvalidInstanceError ? error.message : safeErrorMessage(error)
    throw new InvalidInstanceError(`createServices or operations failed: ${reason}`, { cause: error })
  }
}

type ExtensionCheck = { readonly checked: CheckedExtension | null; readonly problems: readonly string[] }

function checkOperations(extension: ExtensionParts): ExtensionCheck {
  const handle = createExtensionCoreHandle()
  let operations: readonly ExtensionOperation[]

  try {
    operations = buildOperations(extension, handle)
  } catch (error: unknown) {
    if (!(error instanceof InvalidInstanceError)) {
      throw error
    }

    return { checked: null, problems: [error.message] }
  }

  const checks = operations.map((operation, index) => {
    const parts = ExtensionOperation.partsOf(operation)

    return { label: operationLabel(parts, index), ...checkOperation(extension.namespace, parts) }
  })
  const checked = checks.flatMap((check) => (check.checked === null ? [] : [check.checked]))
  const problems = [...checks.flatMap((check) => check.problems.map((problem) => `${check.label}: ${problem}`)), ...repeatedProblems(checked)]

  return { checked: { namespace: extension.namespace, tables: extension.tables, operations: checked, handle }, problems }
}

function checkExtension(declared: Extension, index: number, hasMigrations: boolean): ExtensionCheck {
  const extension = Extension.partsOf(declared)

  if (extension === null) {
    return { checked: null, problems: [`extension ${index + 1}: was not made with defineExtension`] }
  }

  const shape = extensionShape.safeParse(extension)

  if (!shape.success) {
    return { checked: null, problems: shapeProblems(shape.error).map((problem) => `extension ${index + 1}: ${problem}`) }
  }

  const { namespace, tables } = extension
  const operations = checkOperations(extension)
  const problems = [
    ...(NAMESPACE.test(namespace) ? [] : ['the namespace must be 2 to 20 lower-case letters and digits, starting with a letter']),
    ...tables.flatMap(tableProblems),
    ...(tables.length > 0 && !hasMigrations ? ['it has tables, and the instance has no migrationsFolder'] : []),
    ...operations.problems,
  ]

  return { checked: operations.checked, problems: problems.map((problem) => `extension "${namespace}": ${problem}`) }
}

/**
 * Checks what an instance declares as `extensions` and builds each one's
 * operations. Throws one `InvalidInstanceError` naming every problem.
 */
export function checkExtensions(declared: readonly Extension[] = [], options: { readonly hasMigrations: boolean }): readonly CheckedExtension[] {
  if (!Array.isArray(declared)) {
    throw new InvalidInstanceError("The instance's extensions are invalid: they must be a list.")
  }

  const list: readonly Extension[] = declared
  const checks = list.map((extension, index) => checkExtension(extension, index, options.hasMigrations))
  const checked = checks.flatMap((check) => (check.checked === null ? [] : [check.checked]))
  const repeated = firstRepeated(checked.map((extension) => extension.namespace))
  const problems = [...checks.flatMap((check) => check.problems), ...(repeated === undefined ? [] : [`the namespace "${repeated}" is used twice`])]

  if (problems.length > 0) {
    throw new InvalidInstanceError(`The instance's extensions are invalid: ${problems.join('; ')}.`)
  }

  return checked
}
