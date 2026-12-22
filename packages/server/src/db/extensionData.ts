import { isSQLWrapper } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import { actorId, auditActorOf } from '../actor.ts'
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
import { handled } from '../extensions/operationLife.ts'
import type { OperationLife } from '../extensions/operationLife.ts'
import type { CoreRefusal } from '../extensions/refusals.ts'
import type { Logger } from '../logger.ts'
import { isStorableId } from '../records/textRules.ts'
import { throwIfCancelled, WriteCancelledError } from '../services/writeCancellation.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database, DatabaseExecutor } from './connection.ts'
import { findPostgresError } from './workspaceConstraints.ts'
import { withinExtensionWorkspace } from './workspaceScope.ts'
import type { ExtensionTable } from './workspaceScope.ts'
import { lockActorForShare } from './workspaceWrites.ts'

/**
 * The only way an extension reaches its own tables (VEL-762, ADR-0033).
 *
 * The helpers are made for one operation and one caller, and bound to one
 * workspace core has already resolved. Every statement takes its condition
 * from `withinExtensionWorkspace`, and only the extension's declared tables
 * are accepted. A write commits with its audit entry or not at all.
 *
 * Every call goes through the operation's life (`extensions/operationLife.ts`),
 * which stops one made after the operation, or beside a write.
 */

export const EXTENSION_SELECT_DEFAULT = 100
export const EXTENSION_SELECT_MAX = 1000

export interface ExtensionDataBinding {
  readonly namespace: string
  readonly tables: readonly ExtensionTable[]
  readonly life: OperationLife
  /** True when the role is enough for this operation. Asked again inside each write. */
  readonly allows: (role: WorkspaceRole) => boolean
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
 * The rows of a statement, once each is seen to be in the workspace. The
 * condition on the statement keeps them there, unless the extension put text
 * into raw SQL that closes core's parentheses. Throwing undoes a write.
 *
 * Drizzle built each row from `table`, but gives rows of a table known only by
 * a type parameter as `unknown` values. The cast says which table they came from.
 */
function rowsOf<Table extends ExtensionTable>(binding: ExtensionDataBinding, _table: Table, rows: readonly Readonly<Record<string, unknown>>[]): readonly ExtensionRow<Table>[] {
  if (rows.some((row) => row.workspaceId !== binding.life.workspace.id)) {
    throw new Error("An extension's statement reached a row of another workspace. Never put text from a request into raw SQL")
  }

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
    .where(withinExtensionWorkspace(binding.life.workspace, source, options.where))
    .orderBy(...order)
    .limit(limitOf(options))
    .offset(offsetOf(options))

  return rowsOf(binding, table, await (lock === 'update' ? query.for('update') : query))
}

function readsOf(executor: DatabaseExecutor, binding: ExtensionDataBinding): ExtensionReads {
  return {
    select: (table, options = {}) => binding.life.call('read', () => selectRows(executor, binding, table, options, 'none')),
    count: (table, where) =>
      binding.life.call('read', async () => {
        assertDeclared(binding, table)

        return executor.$count(table, withinExtensionWorkspace(binding.life.workspace, table, where))
      }),
  }
}

/**
 * Refuses values that name the workspace, which core sets, so a row never
 * moves to another one. Refuses SQL as a value too: a subquery there could
 * copy another workspace's rows into this one. The types leave both out.
 */
function assertPlainValues(values: object): void {
  if ('workspaceId' in values) {
    throw new Error('An extension may not set workspaceId. Core sets it')
  }

  if (Object.values(values).some((value) => isSQLWrapper(value))) {
    throw new Error('An extension may not set a column to SQL. Read the row with selectForUpdate, and set a value')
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
  rows.forEach(assertPlainValues)

  if (rows.length === 0) {
    return []
  }

  return rowsOf(binding, table, await tx.insert(source).values(rows.map((row) => ({ ...row, workspaceId: binding.life.workspace.id }))).returning())
}

async function updateRows<Table extends ExtensionTable>(
  tx: DatabaseExecutor,
  binding: ExtensionDataBinding,
  table: Table,
  values: ExtensionUpdate<Table>,
  where: SQL,
): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)
  assertPlainValues(values)
  assertCondition(where)

  const source: ExtensionTable = table

  return rowsOf(binding, table, await tx.update(source).set({ ...values }).where(withinExtensionWorkspace(binding.life.workspace, source, where)).returning())
}

async function deleteRows<Table extends ExtensionTable>(tx: DatabaseExecutor, binding: ExtensionDataBinding, table: Table, where: SQL): Promise<readonly ExtensionRow<Table>[]> {
  assertDeclared(binding, table)
  assertCondition(where)

  const source: ExtensionTable = table

  return rowsOf(binding, table, await tx.delete(source).where(withinExtensionWorkspace(binding.life.workspace, source, where)).returning())
}

interface TrackedTransaction {
  readonly transaction: ExtensionTransaction
  /** Ends the extension's use of the transaction. */
  readonly close: () => void
  /**
   * Whether the closed transaction changed a row. Throws the first statement
   * that failed, even one the extension caught: Postgres has already given up
   * on the transaction by then. Throws when a statement is still running,
   * because its change would go unrecorded.
   */
  readonly changed: () => boolean
}

function trackTransaction(tx: DatabaseExecutor, binding: ExtensionDataBinding): TrackedTransaction {
  let open = true
  let running = 0
  let changed = false
  let failure: { readonly error: unknown } | null = null

  const track = async <Row>(statement: () => Promise<readonly Row[]>, changes: boolean): Promise<readonly Row[]> => {
    if (!open || binding.life.hasEnded()) {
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

  const run = <Row>(statement: () => Promise<readonly Row[]>, changes: boolean) => handled(track(statement, changes))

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

type Refused<Refusal extends string> = Extract<ExtensionOutcome<never, Refusal | CoreRefusal>, { readonly kind: 'refused' }>

/** Thrown inside the transaction to undo a write that ends in a refusal. Never leaves this file. */
class WriteUndoneError extends Error {
  override readonly name = 'WriteUndoneError'
}

/** The audit entry's own part of a change. Throws, undoing the write, when the extension gives none that can be kept. */
function describeChange<Action extends string, Value>(change: ExtensionChange<Action, Value, string>, value: Value): { readonly action: string; readonly targetId: string } {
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
function constraintRefusal<Refusal extends string>(error: unknown, constraints: Readonly<Record<string, Refusal>> = {}): Refusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code) || database.constraint_name === undefined) {
    return null
  }

  return Object.hasOwn(constraints, database.constraint_name) ? (constraints[database.constraint_name] ?? null) : null
}

interface Write<Action extends string, Value, Refusal extends string> {
  readonly change: ExtensionChange<Action, Value, Refusal>
  readonly work: (tx: ExtensionTransaction) => Promise<ExtensionOutcome<Value, Refusal>>
  /** Undoes the write, and answers with `refusal`. */
  readonly refuse: (refusal: Refused<Refusal>) => never
}

/** The part of a write inside its transaction. Throws to undo it. */
async function changeRows<Action extends string, Value, Refusal extends string>(tx: DatabaseExecutor, binding: ExtensionDataBinding, { change, work, refuse }: Write<Action, Value, Refusal>) {
  const { life, namespace } = binding
  const { caller, workspace } = life
  // The role was read before the operation ran. A removal or demotion since then stops the write.
  const role = await lockActorForShare(tx, workspace.id, caller.actor)

  if (role === null || !binding.allows(role)) {
    return refuse({ kind: 'refused', refusal: role === null ? 'not_found' : 'forbidden' })
  }

  const tracked = trackTransaction(tx, binding)
  const outcome = await work(tracked.transaction).finally(tracked.close)

  if (outcome.kind !== 'ok') {
    return refuse(outcome)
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

  life.throwIfFailed()
  throwIfCancelled(life.signal)

  return { outcome, recorded }
}

async function writeRows<Action extends string, Value, Refusal extends string>(
  { db, logger }: ExtensionDataDependencies,
  binding: ExtensionDataBinding,
  change: ExtensionChange<Action, Value, Refusal>,
  work: Write<Action, Value, Refusal>['work'],
): Promise<ExtensionOutcome<Value, Refusal | CoreRefusal>> {
  const { caller, workspace } = binding.life
  const undone: { refusal: Refused<Refusal> | null } = { refusal: null }
  const refuse = (refusal: Refused<Refusal>): never => {
    undone.refusal = refusal
    throw new WriteUndoneError("An extension's write was refused")
  }

  try {
    const { outcome, recorded } = await db.transaction((tx) => changeRows(tx, binding, { change, work, refuse }))

    if (recorded !== null) {
      logger.info('extension: changed', { extension: binding.namespace, ...recorded, workspaceId: workspace.id, by: actorId(caller.actor) })
    }

    return outcome
  } catch (error: unknown) {
    if (error instanceof WriteUndoneError && undone.refusal !== null) {
      return undone.refusal
    }

    const refusal = error instanceof WriteCancelledError ? 'cancelled' : constraintRefusal(error, change.constraints)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/** The helpers for one operation. */
export function createExtensionData(dependencies: ExtensionDataDependencies, binding: ExtensionDataBinding): ExtensionWrites {
  return {
    ...readsOf(dependencies.db, binding),
    write: (change, work) => binding.life.write(() => writeRows(dependencies, binding, change, work)),
  }
}
