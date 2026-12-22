import type { SQL } from 'drizzle-orm'

import { actorId, auditActorOf } from '../actor.ts'
import type { Caller } from '../actor.ts'
import { EXTENSION_ACTION_PATTERN } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type {
  ExtensionChange,
  ExtensionInsert,
  ExtensionOutcome,
  ExtensionReads,
  ExtensionRow,
  ExtensionSelect,
  ExtensionTransaction,
  ExtensionUpdate,
  ExtensionWrites,
} from '../extensions/extension.ts'
import type { Logger } from '../logger.ts'
import { isStorableId } from '../records/textRules.ts'
import { throwIfCancelled, WriteCancelledError } from '../services/writeCancellation.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database, DatabaseExecutor } from './connection.ts'
import { findPostgresError } from './workspaceConstraints.ts'
import { withinExtensionWorkspace } from './workspaceScope.ts'
import type { ExtensionTable, ScopedWorkspace } from './workspaceScope.ts'
import { lockActorForShare } from './workspaceWrites.ts'

/**
 * The only way an extension reaches its own tables (VEL-762, ADR-0033).
 *
 * The helpers are made for one operation and one caller, and bound to one
 * workspace core has already resolved. Every statement takes its condition
 * from `withinExtensionWorkspace`, and only the extension's declared tables
 * are accepted. A write commits with its audit entry or not at all.
 */

export const EXTENSION_SELECT_DEFAULT = 100
export const EXTENSION_SELECT_MAX = 1000

export interface ExtensionDataBinding {
  readonly namespace: string
  readonly tables: readonly ExtensionTable[]
  readonly caller: Caller
  readonly workspace: ScopedWorkspace
  /** True when the role is enough for this operation. Asked again inside each write. */
  readonly allows: (role: WorkspaceRole) => boolean
  /** Null in an operation declared `read`, which then cannot write. */
  readonly writes: { readonly signal: AbortSignal } | null
}

export interface ExtensionDataDependencies {
  readonly db: Database
  readonly logger: Logger
}

/** Refuses a table the extension did not declare. The types cannot: a core table fits them too. */
function assertDeclared(binding: ExtensionDataBinding, table: ExtensionTable): void {
  if (!binding.tables.includes(table)) {
    throw new Error(`Extension "${binding.namespace}" used a table it does not list in tables`)
  }
}

/**
 * Drizzle built each row from `table`, but gives rows of a table known only by
 * a type parameter as `unknown` values. This says which table they came from.
 */
function rowsOf<Table extends ExtensionTable>(_table: Table, rows: readonly Readonly<Record<string, unknown>>[]): readonly ExtensionRow<Table>[] {
  return rows as readonly ExtensionRow<Table>[]
}

function limitOf({ limit = EXTENSION_SELECT_DEFAULT }: ExtensionSelect): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > EXTENSION_SELECT_MAX) {
    throw new RangeError(`An extension's select takes a limit of 1 to ${EXTENSION_SELECT_MAX}`)
  }

  return limit
}

function offsetOf({ offset = 0 }: ExtensionSelect): number {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError("An extension's select takes an offset of 0 or more")
  }

  return offset
}

async function selectRows<Table extends ExtensionTable>(
  executor: DatabaseExecutor,
  binding: ExtensionDataBinding,
  table: Table,
  options: ExtensionSelect,
  lock: 'none' | 'update',
): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)

  const source: ExtensionTable = table
  const order = options.orderBy === undefined ? [] : [options.orderBy].flat()
  const query = executor
    .select()
    .from(source)
    .where(withinExtensionWorkspace(binding.workspace, source, options.where))
    .orderBy(...order)
    .limit(limitOf(options))
    .offset(offsetOf(options))

  return rowsOf(table, await (lock === 'update' ? query.for('update') : query))
}

function readsOf(executor: DatabaseExecutor, binding: ExtensionDataBinding): ExtensionReads {
  return {
    select: (table, options = {}) => selectRows(executor, binding, table, options, 'none'),
    count: async (table, where) => {
      assertDeclared(binding, table)

      return executor.$count(table, withinExtensionWorkspace(binding.workspace, table, where))
    },
  }
}

/** Refuses values that name the workspace. Core sets it, and a row never moves to another one. */
function assertNoWorkspace(values: object): void {
  if ('workspaceId' in values) {
    throw new Error('An extension may not set workspaceId. Core sets it')
  }
}

function assertCondition(where: SQL | undefined): asserts where is SQL {
  if (where === undefined) {
    throw new Error("An extension's update or delete needs a condition")
  }
}

async function insertRows<Table extends ExtensionTable>(
  tx: DatabaseExecutor,
  binding: ExtensionDataBinding,
  table: Table,
  values: ExtensionInsert<Table> | readonly ExtensionInsert<Table>[],
): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)

  const source: ExtensionTable = table
  const rows: readonly object[] = Array.isArray(values) ? values : [values]
  rows.forEach(assertNoWorkspace)

  if (rows.length === 0) {
    return []
  }

  return rowsOf(table, await tx.insert(source).values(rows.map((row) => ({ ...row, workspaceId: binding.workspace.id }))).returning())
}

async function updateRows<Table extends ExtensionTable>(
  tx: DatabaseExecutor,
  binding: ExtensionDataBinding,
  table: Table,
  values: ExtensionUpdate<Table>,
  where: SQL,
): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)
  assertNoWorkspace(values)
  assertCondition(where)

  const source: ExtensionTable = table

  return rowsOf(table, await tx.update(source).set({ ...values }).where(withinExtensionWorkspace(binding.workspace, source, where)).returning())
}

async function deleteRows<Table extends ExtensionTable>(tx: DatabaseExecutor, binding: ExtensionDataBinding, table: Table, where: SQL): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)
  assertCondition(where)

  const source: ExtensionTable = table

  return rowsOf(table, await tx.delete(source).where(withinExtensionWorkspace(binding.workspace, source, where)).returning())
}

interface TrackedTransaction {
  readonly transaction: ExtensionTransaction
  /** Ends the extension's use of the transaction. */
  readonly close: () => void
  /**
   * Whether the closed transaction changed a row. Throws the first statement that failed, even one the extension
   * caught: Postgres has already given up on the transaction by then. Throws
   * when a statement is still running, because its change would go unrecorded.
   */
  readonly changed: () => boolean
}

function trackTransaction(tx: DatabaseExecutor, binding: ExtensionDataBinding): TrackedTransaction {
  let open = true
  let running = 0
  let changed = false
  let failure: { readonly error: unknown } | null = null

  const run = async <Row>(statement: () => Promise<readonly Row[]>, changes: boolean): Promise<readonly Row[]> => {
    if (!open) {
      throw new Error('An extension used a transaction after its write had ended')
    }

    running += 1

    try {
      const rows = await statement()
      changed ||= changes && rows.length > 0

      return rows
    } catch (error: unknown) {
      failure ??= { error }
      throw error
    } finally {
      running -= 1
    }
  }

  return {
    transaction: {
      select: (table, options = {}) => run(() => selectRows(tx, binding, table, options, 'none'), false),
      selectForUpdate: (table, options = {}) => run(() => selectRows(tx, binding, table, options, 'update'), false),
      insert: (table, values) => run(() => insertRows(tx, binding, table, values), true),
      update: (table, values, where) => run(() => updateRows(tx, binding, table, values, where), true),
      delete: (table, where) => run(() => deleteRows(tx, binding, table, where), true),
    },
    close: () => {
      open = false
    },
    changed: () => {
      if (failure !== null) {
        throw failure.error
      }

      if (running > 0) {
        throw new Error("An extension's write ended before one of its statements did. Await each one")
      }

      return changed
    },
  }
}

/** Thrown inside the transaction to undo it. Caught by `writeRows`; never leaves this file. */
class WriteRefusedError extends Error {
  override readonly name = 'WriteRefusedError'
  readonly refusal: Extract<ExtensionOutcome<never>, { readonly kind: 'refused' }>

  constructor(refusal: Extract<ExtensionOutcome<never>, { readonly kind: 'refused' }>) {
    super("An extension's write was refused")
    this.refusal = refusal
  }
}

/** The audit entry's own part of a change. Throws, undoing the write, when the extension gives none that can be kept. */
function describeChange<Action extends string, Value>(change: ExtensionChange<Action, Value>, value: Value): { readonly action: string; readonly targetId: string } {
  const action: unknown = change.action
  const targetId: unknown = typeof change.targetId === 'function' ? change.targetId(value) : change.targetId

  if (typeof action !== 'string' || !EXTENSION_ACTION_PATTERN.test(action)) {
    throw new Error("An extension's write changed rows and gave no action for the audit log in lower-case letters, digits and underscores")
  }

  if (typeof targetId !== 'string' || !isStorableId(targetId)) {
    throw new Error("An extension's write changed rows and gave no target id for the audit log")
  }

  return { action, targetId }
}

/** Postgres's codes for a unique, a foreign key and a restrict violation. */
const CONSTRAINT_CODES: ReadonlySet<string> = new Set(['23505', '23503', '23001'])

/** The refusal the extension declared for the constraint an error broke. Null for any other error. */
function constraintRefusal(error: unknown, constraints: Readonly<Record<string, string>> = {}): string | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code) || database.constraint_name === undefined) {
    return null
  }

  return Object.hasOwn(constraints, database.constraint_name) ? (constraints[database.constraint_name] ?? null) : null
}

/** The part of a write inside its transaction. Throws to undo it. */
async function changeRows<Action extends string, Value>(
  tx: DatabaseExecutor,
  binding: ExtensionDataBinding,
  signal: AbortSignal,
  change: ExtensionChange<Action, Value>,
  work: (tx: ExtensionTransaction) => Promise<ExtensionOutcome<Value>>,
) {
  const { caller, namespace, workspace } = binding
  // The role was read before the operation ran. A removal or demotion since then stops the write.
  const role = await lockActorForShare(tx, workspace.id, caller.actor)

  if (role === null || !binding.allows(role)) {
    throw new WriteRefusedError({ kind: 'refused', refusal: role === null ? 'not_found' : 'forbidden' })
  }

  const tracked = trackTransaction(tx, binding)
  const outcome = await work(tracked.transaction).finally(tracked.close)

  if (outcome.kind !== 'ok') {
    throw new WriteRefusedError(outcome)
  }

  const recorded = tracked.changed() ? describeChange(change, outcome.value) : null

  if (recorded !== null) {
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'extension.changed',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: recorded.targetId,
      details: { extension: namespace, action: recorded.action },
    })
  }

  throwIfCancelled(signal)

  return { outcome, recorded }
}

/** The refusal behind an error that undid a write. Throws an error that is not one. */
function refusalOf(error: unknown, constraints: Readonly<Record<string, string>> | undefined): WriteRefusedError['refusal'] {
  if (error instanceof WriteRefusedError) {
    return error.refusal
  }

  const refusal = error instanceof WriteCancelledError ? 'cancelled' : constraintRefusal(error, constraints)

  if (refusal === null) {
    throw error
  }

  return { kind: 'refused', refusal }
}

async function writeRows<Action extends string, Value>(
  { db, logger }: ExtensionDataDependencies,
  binding: ExtensionDataBinding,
  signal: AbortSignal,
  change: ExtensionChange<Action, Value>,
  work: (tx: ExtensionTransaction) => Promise<ExtensionOutcome<Value>>,
): Promise<ExtensionOutcome<Value>> {
  const { caller, namespace, workspace } = binding

  try {
    const { outcome, recorded } = await db.transaction((tx) => changeRows(tx, binding, signal, change, work))

    if (recorded !== null) {
      logger.info('extension: changed', { extension: namespace, ...recorded, workspaceId: workspace.id, by: actorId(caller.actor) })
    }

    return outcome
  } catch (error: unknown) {
    return refusalOf(error, change.constraints)
  }
}

/** The helpers for one operation. */
export function createExtensionData(dependencies: ExtensionDataDependencies, binding: ExtensionDataBinding): ExtensionWrites {
  return {
    ...readsOf(dependencies.db, binding),
    write: async (change, work) => {
      if (binding.writes === null) {
        throw new Error(`Extension "${binding.namespace}" tried to write in an operation declared 'read'`)
      }

      return writeRows(dependencies, binding, binding.writes.signal, change, work)
    },
  }
}
