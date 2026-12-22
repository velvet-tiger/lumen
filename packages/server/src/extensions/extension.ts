import type { InferInsertModel, InferSelectModel, SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { z } from 'zod'

import type { AuditSurface } from '../audit/events.ts'
import type { ExtensionTable, ScopedWorkspace } from '../db/workspaceScope.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { findTextProblem } from '../records/textRules.ts'
import type { ExtensionCore } from './extensionCore.ts'
import type { ExtensionCaller } from './operationLife.ts'
import type { CoreRefusal } from './refusals.ts'

/**
 * How an instance adds REST routes and MCP tools of its own (VEL-762,
 * ADR-0033).
 *
 * An extension declares operations. Each operation has one REST route and may
 * have an MCP tool. Core builds both from the one declaration
 * (`routes/extensions.ts`, `mcp/tools/extensionTools.ts`), so a tool always has
 * a route, and the two behave the same. The extension never sees a request, an
 * MCP message or the database handle. It gets the caller, a workspace core has
 * already resolved, and helpers that only reach that workspace.
 */

/**
 * What an operation answers. The value is sent as JSON, so a `Date` arrives as
 * text. `Refusal` is the codes it may refuse with: core's when left out.
 */
export type ExtensionOutcome<Value, Refusal extends string = CoreRefusal> =
  | { readonly kind: 'ok'; readonly value: Value }
  /** A core code, or one the operation declares in `refusals`. Any other is an internal error. */
  | { readonly kind: 'refused'; readonly refusal: Refusal; readonly issues?: readonly RecordIssue[] | undefined }

/**
 * An outcome as a function given to core returns it. The same type as
 * `ExtensionOutcome`, with each half written out again. TypeScript infers from
 * one member of a union at a time, and stops at the first that has the same
 * name. The second gives it somewhere to put a refusal written in place beside
 * one that a helper function returned.
 */
type Answer<Value, Refusal extends string> =
  | ExtensionOutcome<Value, Refusal>
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: Refusal; readonly issues?: readonly RecordIssue[] | undefined }

export type ExtensionRow<Table extends ExtensionTable> = InferSelectModel<Table>
/** `workspaceId` is core's to set. */
export type ExtensionInsert<Table extends ExtensionTable> = Omit<InferInsertModel<Table>, 'workspaceId'>
export type ExtensionUpdate<Table extends ExtensionTable> = Partial<ExtensionInsert<Table>>

type OrderBy = SQL | PgColumn

export interface ExtensionSelect {
  /** Applies within the workspace. It cannot widen it. */
  readonly where?: SQL | undefined
  readonly orderBy?: OrderBy | readonly OrderBy[] | undefined
  /** 1 to 1,000. 100 when left out. */
  readonly limit?: number | undefined
  readonly offset?: number | undefined
}

/** Reads of the extension's own tables, in the operation's workspace only. */
export interface ExtensionReads {
  readonly select: <Table extends ExtensionTable>(table: Table, options?: ExtensionSelect) => Promise<readonly ExtensionRow<Table>[]>
  readonly count: (table: ExtensionTable, where?: SQL) => Promise<number>
}

/** The statements of one write. They work only until the write's function returns, and each must be awaited. */
export interface ExtensionTransaction {
  readonly select: ExtensionReads['select']
  /** As `select`, and locks the rows until the write ends. */
  readonly selectForUpdate: ExtensionReads['select']
  /** The rows as stored. `insert` and `update` take values, never SQL. To count up, read the row with `selectForUpdate` first. */
  readonly insert: <Table extends ExtensionTable>(table: Table, values: ExtensionInsert<Table> | readonly ExtensionInsert<Table>[]) => Promise<readonly ExtensionRow<Table>[]>
  /** The rows it changed. `where` is required, so a missing condition never means every row. */
  readonly update: <Table extends ExtensionTable>(table: Table, values: ExtensionUpdate<Table>, where: SQL) => Promise<readonly ExtensionRow<Table>[]>
  /** The rows it removed. */
  readonly delete: <Table extends ExtensionTable>(table: Table, where: SQL) => Promise<readonly ExtensionRow<Table>[]>
}

/** `never` for a plain `string`, so an action is written in the code and never made from input. */
type Literal<Text extends string> = string extends Text ? never : Text

/** What the audit entry says about a write, and which constraint violations are refusals. */
export interface ExtensionChange<Action extends string, Value, Refusal extends string> {
  /** What happened, such as `shift_added`: lower-case letters, digits and underscores, at most 50. */
  readonly action: Literal<Action>
  /** The id of the item changed. Never free text: the audit log keeps it. */
  readonly targetId: string | ((value: Value) => string)
  /** A unique or foreign key constraint's name, and the refusal to answer when the write breaks it. A constraint left out is an internal error. */
  readonly constraints?: Readonly<Record<string, Refusal>> | undefined
}

export interface ExtensionWrites extends ExtensionReads {
  /**
   * Runs `work` in one transaction with its audit entry. Core checks the
   * caller's role again inside it. A refusal, an error or a cancelled request
   * undoes everything. Until it ends, only `tx` works: every other call on
   * `data` or on core's services throws.
   */
  readonly write: <const Action extends string, Value, Refusal extends string = never>(
    change: ExtensionChange<Action, Value, Refusal>,
    work: (tx: ExtensionTransaction) => Promise<Answer<Value, Refusal>>,
  ) => Promise<ExtensionOutcome<Value, Refusal | CoreRefusal>>
}

/** What every operation gets. It works until the operation answers, and throws after that. */
export interface ExtensionContext {
  /** Pass it to core's services. They accept no other. */
  readonly caller: ExtensionCaller
  /** The person who called, or the person an API key or a connected app acts for. */
  readonly accountId: string
  /** `ui`, `api` or `mcp`. */
  readonly surface: AuditSurface
  /** Already resolved, with the caller's role in it. */
  readonly workspace: ScopedWorkspace
  /** Aborts when nobody is waiting for the answer any more. */
  readonly signal: AbortSignal
  /** What a write says about itself. Both are there on MCP. Either may be missing on REST. */
  readonly provenance: Provenance
  readonly data: ExtensionReads
}

/** What an operation with write access gets. */
export interface ExtensionWriteContext extends ExtensionContext {
  readonly data: ExtensionWrites
}

export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

type OperationInput<Input extends z.ZodRawShape> = z.output<z.ZodObject<Input, z.core.$strict>>

interface OperationSpecBase<Input extends z.ZodRawShape, Code extends string> {
  /** Snake case, unique in the extension. The tool is `ext_<namespace>_<name>`. */
  readonly name: string
  /** Narrows the operation to workspace owners. An API key or a connected app is never an owner, so it goes with no `tool`. */
  readonly role?: 'owner' | undefined
  /** The operation's own input, the same on both surfaces. */
  readonly input: Input
  /** The operation's own refusal codes, each with its 4xx status. */
  readonly refusals?: Readonly<Record<Code, number>> | undefined
  /** Left out: the operation has a route only. */
  readonly tool?: { readonly title: string; readonly description: string } | undefined
}

export interface ReadOperationSpec<Input extends z.ZodRawShape, Value, Code extends string = never> extends OperationSpecBase<Input, Code> {
  readonly access: 'read'
  /** Mounted at `/v1/ext/<namespace>/workspaces/:slug<path>`. A `:name` in the path is an input. */
  readonly route: { readonly method: 'GET'; readonly path: `/${string}` }
  readonly run: (context: ExtensionContext, input: OperationInput<Input>) => Promise<Answer<Value, CoreRefusal | NoInfer<Code>>>
}

export interface WriteOperationSpec<Input extends z.ZodRawShape, Value, Code extends string = never> extends OperationSpecBase<Input, Code> {
  /** Needs editor or owner. */
  readonly access: 'write'
  readonly route: { readonly method: (typeof WRITE_METHODS)[number]; readonly path: `/${string}` }
  readonly run: (context: ExtensionWriteContext, input: OperationInput<Input>) => Promise<Answer<Value, CoreRefusal | NoInfer<Code>>>
}

export type OperationSpec<Input extends z.ZodRawShape, Value, Code extends string = never> = ReadOperationSpec<Input, Value, Code> | WriteOperationSpec<Input, Value, Code>

/** What an operation answered, before core has checked its code is one it declares. */
export type AnyOutcome = ExtensionOutcome<unknown, string>

/** An operation's input, checked and ready to run, or what is wrong with it. */
export type PreparedOperation =
  | { readonly kind: 'ready'; readonly run: (context: ExtensionWriteContext) => Promise<AnyOutcome> }
  | { readonly kind: 'invalid'; readonly issues: readonly RecordIssue[] }

/** What core reads of an operation. Its types are sealed in, so operations of different shapes fit in one list. */
export interface OperationParts {
  readonly declared: Omit<OperationSpec<z.ZodRawShape, unknown, string>, 'run'>
  /** Parses the input once, so a transform runs once. */
  readonly prepare: (input: unknown) => Promise<PreparedOperation>
}

/** An operation of an extension. Only `defineOperation` makes one, and only core looks inside. */
export class ExtensionOperation {
  readonly #parts: OperationParts

  constructor(parts: OperationParts) {
    this.#parts = parts
  }

  /** Null for a value `defineOperation` did not make. */
  static partsOf(operation: unknown): OperationParts | null {
    return typeof operation === 'object' && operation !== null && #parts in operation ? operation.#parts : null
  }
}

export function defineOperation<Input extends z.ZodRawShape, Value, Code extends string = never>(spec: OperationSpec<Input, Value, Code>): ExtensionOperation {
  const { run, ...declared } = spec

  return new ExtensionOperation({
    declared,
    prepare: async (input) => {
      const problem = findTextProblem(input)

      if (problem !== null) {
        return { kind: 'invalid', issues: [problem] }
      }

      const parsed = await z.object(spec.input).strict().safeParseAsync(input)

      return parsed.success
        ? { kind: 'ready', run: (context) => run(context, parsed.data) }
        : { kind: 'invalid', issues: toRecordIssues(parsed.error, null) }
    },
  })
}

export interface ExtensionSpec<Services> {
  /** 2 to 20 lower-case letters and digits, starting with a letter. In every route and tool name. */
  readonly namespace: string
  /** The instance's own tables this extension reads or writes. Each has a NOT NULL `workspaceId` that references `workspace`. */
  readonly tables: readonly ExtensionTable[]
  /** Called once, when the instance is checked. Core's services answer only inside an operation, so only keep them here. */
  readonly createServices: (core: ExtensionCore) => Services
  readonly operations: (services: Services) => readonly ExtensionOperation[]
}

/** What core reads of an extension, with the type of its services sealed in. */
export interface ExtensionParts {
  readonly namespace: string
  readonly tables: readonly ExtensionTable[]
  readonly build: (core: ExtensionCore) => readonly ExtensionOperation[]
}

/** An extension of an instance. Only `defineExtension` makes one, and only core looks inside. */
export class Extension {
  readonly #parts: ExtensionParts

  constructor(parts: ExtensionParts) {
    this.#parts = parts
  }

  /** Null for a value `defineExtension` did not make. */
  static partsOf(extension: unknown): ExtensionParts | null {
    return typeof extension === 'object' && extension !== null && #parts in extension ? extension.#parts : null
  }
}

export function defineExtension<Services>(spec: ExtensionSpec<Services>): Extension {
  return new Extension({ namespace: spec.namespace, tables: spec.tables, build: (core) => spec.operations(spec.createServices(core)) })
}
