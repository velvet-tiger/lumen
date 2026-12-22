import type { InferInsertModel, InferSelectModel, SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { ExtensionTable, ScopedWorkspace } from '../db/workspaceScope.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { findTextProblem } from '../records/textRules.ts'
import type { ExtensionCore } from './extensionCore.ts'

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

/** What an operation answers. The value is sent as JSON, so a `Date` arrives as text. */
export type ExtensionOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  /** `refusal` is a core code or one the operation declares in `refusals`. Any other is an internal error. */
  | { readonly kind: 'refused'; readonly refusal: string; readonly issues?: readonly RecordIssue[] | undefined }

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
  /** The rows as stored. */
  readonly insert: <Table extends ExtensionTable>(table: Table, values: ExtensionInsert<Table> | readonly ExtensionInsert<Table>[]) => Promise<readonly ExtensionRow<Table>[]>
  /** The rows it changed. `where` is required, so a missing condition never means every row. */
  readonly update: <Table extends ExtensionTable>(table: Table, values: ExtensionUpdate<Table>, where: SQL) => Promise<readonly ExtensionRow<Table>[]>
  /** The rows it removed. */
  readonly delete: <Table extends ExtensionTable>(table: Table, where: SQL) => Promise<readonly ExtensionRow<Table>[]>
}

/** `never` for a plain `string`, so an action is written in the code and never made from input. */
type Literal<Text extends string> = string extends Text ? never : Text

/** What the audit entry says about a write, and which constraint violations are refusals. */
export interface ExtensionChange<Action extends string, Value> {
  /** What happened, such as `shift_added`: lower-case letters, digits and underscores, at most 50. */
  readonly action: Literal<Action>
  /** The id of the item changed. Never free text: the audit log keeps it. */
  readonly targetId: string | ((value: Value) => string)
  /** A unique or foreign key constraint's name, and the refusal to answer when the write breaks it. A constraint left out is an internal error. */
  readonly constraints?: Readonly<Record<string, string>> | undefined
}

export interface ExtensionWrites extends ExtensionReads {
  /**
   * Runs `work` in one transaction with its audit entry. Core checks the
   * caller's role again inside it. A refusal, an error or a cancelled request
   * undoes everything.
   */
  readonly write: <const Action extends string, Value>(
    change: ExtensionChange<Action, Value>,
    work: (tx: ExtensionTransaction) => Promise<ExtensionOutcome<Value>>,
  ) => Promise<ExtensionOutcome<Value>>
}

/** What every operation gets. */
export interface ExtensionContext {
  /** Pass it to core's services. They accept no other. */
  readonly caller: Caller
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

interface OperationSpecBase<Input extends z.ZodRawShape> {
  /** Snake case, unique in the extension. The tool is `ext_<namespace>_<name>`. */
  readonly name: string
  /** Narrows the operation to workspace owners. An API key or a connected app is never an owner. */
  readonly role?: 'owner' | undefined
  /** The operation's own input, the same on both surfaces. */
  readonly input: Input
  /** The operation's own refusal codes, each with its 4xx status. */
  readonly refusals?: Readonly<Record<string, number>> | undefined
  /** Left out: the operation has a route only. */
  readonly tool?: { readonly title: string; readonly description: string } | undefined
}

export interface ReadOperationSpec<Input extends z.ZodRawShape, Value> extends OperationSpecBase<Input> {
  readonly access: 'read'
  /** Mounted at `/v1/ext/<namespace>/workspaces/:slug<path>`. A `:name` in the path is an input. */
  readonly route: { readonly method: 'GET'; readonly path: `/${string}` }
  readonly run: (context: ExtensionContext, input: OperationInput<Input>) => Promise<ExtensionOutcome<Value>>
}

export interface WriteOperationSpec<Input extends z.ZodRawShape, Value> extends OperationSpecBase<Input> {
  /** Needs editor or owner. */
  readonly access: 'write'
  readonly route: { readonly method: (typeof WRITE_METHODS)[number]; readonly path: `/${string}` }
  readonly run: (context: ExtensionWriteContext, input: OperationInput<Input>) => Promise<ExtensionOutcome<Value>>
}

export type OperationSpec<Input extends z.ZodRawShape, Value> = ReadOperationSpec<Input, Value> | WriteOperationSpec<Input, Value>

/** An operation's input, checked and ready to run, or what is wrong with it. */
export type PreparedOperation =
  | { readonly kind: 'ready'; readonly run: (context: ExtensionWriteContext) => Promise<ExtensionOutcome<unknown>> }
  | { readonly kind: 'invalid'; readonly issues: readonly RecordIssue[] }

/** An operation with its types sealed in, so operations of different shapes fit in one list. Only `defineOperation` makes one. */
export interface ExtensionOperation {
  readonly declared: Omit<OperationSpec<z.ZodRawShape, unknown>, 'run'>
  /** Parses the input once, so a transform runs once. */
  readonly prepare: (input: unknown) => Promise<PreparedOperation>
}

export function defineOperation<Input extends z.ZodRawShape, Value>(spec: OperationSpec<Input, Value>): ExtensionOperation {
  const { run, ...declared } = spec

  return {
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
  }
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

/** An extension with the type of its services sealed in. Only `defineExtension` makes one. */
export interface Extension {
  readonly namespace: string
  readonly tables: readonly ExtensionTable[]
  readonly build: (core: ExtensionCore) => readonly ExtensionOperation[]
}

export function defineExtension<Services>(spec: ExtensionSpec<Services>): Extension {
  return { namespace: spec.namespace, tables: spec.tables, build: (core) => spec.operations(spec.createServices(core)) }
}
