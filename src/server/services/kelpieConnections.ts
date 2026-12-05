import { and, eq } from 'drizzle-orm'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { actorId, auditActorOf } from '../actor.ts'
import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { KELPIE_KEY_LAST_FOUR_LENGTH, kelpieConnection } from '../db/schema/index.ts'
import type { KelpieConnectionStatus } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope, withinScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { kelpieOriginOf } from '../kelpie/kelpieAddress.ts'
import { KELPIE_FAILURE_MESSAGES, KELPIE_FAILURES } from '../kelpie/kelpieClient.ts'
import type { KelpieCheck, KelpieClient, KelpieWorkspace } from '../kelpie/kelpieClient.ts'
import type { Logger } from '../logger.ts'

/**
 * A workspace's connection to Kelpie Cloud (VEL-556, plan §8, ADR-0024).
 *
 * Only an owner of the workspace connects, changes, tests and disconnects.
 * Anyone the workspace reaches to is refused as `forbidden`, and one it does
 * not reach gets `not_found`, the same as a workspace that does not exist.
 *
 * Connecting and changing save the key first, then run a check on it. So a key
 * Kelpie refuses is still saved, and the status says why it fails. A check reads
 * only. It never holds a database transaction open while it calls Kelpie.
 *
 * Connect, change and disconnect each commit with their audit entry. A check
 * writes no audit entry, because a failing key would write one on every test.
 *
 * The key never leaves this service in a value. Callers get its last four
 * characters.
 */

export type KelpieRefusal = 'not_found' | 'forbidden' | 'invalid_input' | 'invalid_address' | 'invalid_key' | 'not_connected'

export type KelpieOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: KelpieRefusal }

/** A connection as the owner sees it. Never the key, only its last four characters. */
export interface KelpieConnectionView {
  readonly status: KelpieConnectionStatus
  /** The origin the key is sent to. Kept after a disconnect. Null before the first connection. */
  readonly baseUrl: string | null
  /** The last four characters of the saved key. Null while disconnected. */
  readonly keyLastFour: string | null
  /** The Kelpie workspace the key reached when a check last worked. Null until one has. */
  readonly kelpieWorkspace: KelpieWorkspace | null
  /** The message for the last failed check. Null when the last check worked, or none has run. */
  readonly lastError: string | null
  readonly lastCheckedAt: Date | null
}

export interface ConnectKelpieInput {
  readonly baseUrl: string
  readonly apiKey: string
}

export interface KelpieConnectionService {
  readonly read: (caller: Caller, workspaceSlug: string) => Promise<KelpieOutcome<KelpieConnectionView>>
  /** Connects a workspace, or changes its connection. Saves the key, then checks it. */
  readonly connect: (caller: Caller, workspaceSlug: string, input: ConnectKelpieInput) => Promise<KelpieOutcome<KelpieConnectionView>>
  /** Checks the saved key again, and records the result. */
  readonly test: (caller: Caller, workspaceSlug: string) => Promise<KelpieOutcome<KelpieConnectionView>>
  /** Removes the saved key. The address stays, so reconnecting needs only the key. */
  readonly disconnect: (caller: Caller, workspaceSlug: string) => Promise<KelpieOutcome<KelpieConnectionView>>
}

export interface KelpieConnectionServiceDependencies {
  readonly db: Database
  readonly cipher: SecretCipher
  readonly client: KelpieClient
  readonly logger: Logger
  readonly now: () => Date
}

/** Kelpie's workspace key format: its `kp_` prefix, then at least 8 characters. Verified on Kelpie Cloud (VEL-555). */
const KELPIE_KEY_PATTERN = /^kp_[A-Za-z0-9_]{8,200}$/u

const connectInputSchema = z.object({ baseUrl: z.string().min(1).max(300), apiKey: z.string().min(1).max(300) })

const storedFailureSchema = z.enum(KELPIE_FAILURES)

type StoredConnection = typeof kelpieConnection.$inferSelect

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
}

interface ParsedConnect {
  readonly origin: string
  readonly apiKey: string
}

/** What a saved connection holds, for the check that runs after the save. */
interface SavedKey {
  readonly workspaceId: string
  readonly baseUrl: string
  readonly sealedKey: string
}

type Refused = { readonly kind: 'refused'; readonly refusal: KelpieRefusal }

function refused(refusal: KelpieRefusal): Refused {
  return { kind: 'refused', refusal }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

export function createKelpieConnectionService(dependencies: KelpieConnectionServiceDependencies): KelpieConnectionService {
  return {
    read: async (caller, workspaceSlug) => {
      const reached = await reachAsOwner(dependencies.db, caller, workspaceSlug)

      if (reached.kind === 'refused') {
        return reached
      }

      return ok(viewOf(await storedConnection(dependencies.db, reached.value.scope, reached.value.workspace.id)))
    },

    connect: (caller, workspaceSlug, input) => connect(dependencies, caller, workspaceSlug, input),

    test: (caller, workspaceSlug) => test(dependencies, caller, workspaceSlug),

    disconnect: (caller, workspaceSlug) => disconnect(dependencies, caller, workspaceSlug),
  }
}

async function connect(
  dependencies: KelpieConnectionServiceDependencies,
  caller: Caller,
  workspaceSlug: string,
  input: ConnectKelpieInput,
): Promise<KelpieOutcome<KelpieConnectionView>> {
  const parsed = parseConnectInput(input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachAsOwner(dependencies.db, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const saved = await dependencies.db.transaction((tx) => saveConnection(tx, dependencies, caller, reached.value.workspace, parsed.value))

  if (saved.kind === 'refused') {
    return saved
  }

  await checkAndRecord(dependencies, saved.value)

  return ok(viewOf(await storedConnection(dependencies.db, reached.value.scope, reached.value.workspace.id)))
}

async function test(dependencies: KelpieConnectionServiceDependencies, caller: Caller, workspaceSlug: string): Promise<KelpieOutcome<KelpieConnectionView>> {
  const reached = await reachAsOwner(dependencies.db, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace } = reached.value
  const stored = await storedConnection(dependencies.db, scope, workspace.id)

  if (stored === undefined || stored.sealedKey === null) {
    return refused('not_connected')
  }

  await checkAndRecord(dependencies, { workspaceId: workspace.id, baseUrl: stored.baseUrl, sealedKey: stored.sealedKey })

  return ok(viewOf(await storedConnection(dependencies.db, scope, workspace.id)))
}

async function disconnect(dependencies: KelpieConnectionServiceDependencies, caller: Caller, workspaceSlug: string): Promise<KelpieOutcome<KelpieConnectionView>> {
  const reached = await reachAsOwner(dependencies.db, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const removed = await dependencies.db.transaction((tx) => removeConnection(tx, dependencies, caller, reached.value.workspace))

  if (removed.kind === 'refused') {
    return removed
  }

  return ok(viewOf(await storedConnection(dependencies.db, reached.value.scope, reached.value.workspace.id)))
}

function parseConnectInput(input: ConnectKelpieInput): KelpieOutcome<ParsedConnect> {
  const body = connectInputSchema.safeParse(input)

  if (!body.success) {
    return refused('invalid_input')
  }

  const origin = kelpieOriginOf(body.data.baseUrl)

  if (origin === null) {
    return refused('invalid_address')
  }

  const apiKey = body.data.apiKey.trim()

  if (!KELPIE_KEY_PATTERN.test(apiKey)) {
    return refused('invalid_key')
  }

  return ok({ origin, apiKey })
}

/** The workspace, if the caller reaches it as an owner, or why not. */
async function reachAsOwner(db: Database, caller: Caller, workspaceSlug: string): Promise<KelpieOutcome<Reached>> {
  const scope = await loadWorkspaceScope(db, caller.actor)
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (workspace.role !== 'owner') {
    return refused('forbidden')
  }

  return ok({ scope, workspace })
}

async function storedConnection(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string): Promise<StoredConnection | undefined> {
  const [row] = await db.select().from(kelpieConnection).where(withinScope(scope, kelpieConnection, workspaceId))

  return row
}

const DISCONNECTED: KelpieConnectionView = {
  status: 'disconnected',
  baseUrl: null,
  keyLastFour: null,
  kelpieWorkspace: null,
  lastError: null,
  lastCheckedAt: null,
}

function viewOf(row: StoredConnection | undefined): KelpieConnectionView {
  if (row === undefined) {
    return DISCONNECTED
  }

  return {
    status: row.status,
    baseUrl: row.baseUrl,
    keyLastFour: row.sealedKey === null ? null : row.keyLastFour,
    kelpieWorkspace:
      row.kelpieWorkspaceId === null || row.kelpieWorkspaceName === null ? null : { id: row.kelpieWorkspaceId, name: row.kelpieWorkspaceName },
    lastError: lastErrorOf(row.lastFailure),
    lastCheckedAt: row.lastCheckedAt,
  }
}

function lastErrorOf(stored: string | null): string | null {
  if (stored === null) {
    return null
  }

  const failure = storedFailureSchema.safeParse(stored)

  // A code this build does not know was written by a newer build. Say so, rather than show no error.
  return failure.success ? KELPIE_FAILURE_MESSAGES[failure.data] : 'Lumen could not read the last check result.'
}

/**
 * Saves a connection in its own transaction, with its audit entry. Returns what
 * was saved, so the check can run after the transaction commits.
 */
async function saveConnection(
  tx: DatabaseExecutor,
  dependencies: KelpieConnectionServiceDependencies,
  caller: Caller,
  workspace: ScopedWorkspace,
  connect: ParsedConnect,
): Promise<KelpieOutcome<SavedKey>> {
  const role = await lockActorForShare(tx, workspace.id, caller.actor)

  if (role === null) {
    return refused('not_found')
  }

  if (role !== 'owner') {
    return refused('forbidden')
  }

  const [existing] = await tx.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, workspace.id)).for('update')
  const previousKey = existing?.sealedKey ?? null
  const wasConnected = previousKey !== null
  const keyReplaced = previousKey === null || !keyMatches(dependencies.cipher, previousKey, workspace.id, connect.apiKey)
  const baseUrlChanged = existing?.baseUrl !== connect.origin
  const sealedKey = dependencies.cipher.seal(connect.apiKey, workspace.id)

  // A Kelpie workspace found with the same key is still the one it reaches. A new key may reach another.
  const values: typeof kelpieConnection.$inferInsert = {
    workspaceId: workspace.id,
    baseUrl: connect.origin,
    sealedKey,
    keyLastFour: connect.apiKey.slice(-KELPIE_KEY_LAST_FOUR_LENGTH),
    status: 'failing',
    kelpieWorkspaceId: keyReplaced ? null : (existing?.kelpieWorkspaceId ?? null),
    kelpieWorkspaceName: keyReplaced ? null : (existing?.kelpieWorkspaceName ?? null),
    lastFailure: 'not_checked',
    lastCheckedAt: null,
    updatedAt: dependencies.now(),
  }

  await tx.insert(kelpieConnection).values(values).onConflictDoUpdate({ target: kelpieConnection.workspaceId, set: values })

  const writer = drizzleAuditWriter(tx)
  const actor = auditActorOf(caller.actor)

  if (wasConnected) {
    await recordAuditEntry(writer, {
      action: 'kelpie_connection.changed',
      actor,
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: workspace.id,
      details: { baseUrlChanged, keyReplaced },
    })
  } else {
    await recordAuditEntry(writer, { action: 'kelpie_connection.connected', actor, surface: caller.surface, workspaceId: workspace.id, targetId: workspace.id, details: {} })
  }

  dependencies.logger.info('kelpie: connection saved', { workspaceId: workspace.id, by: actorId(caller.actor), changed: wasConnected })

  return ok({ workspaceId: workspace.id, baseUrl: connect.origin, sealedKey })
}

/** Clears the saved key in its own transaction, with its audit entry. A connection with no key changes nothing and writes nothing. */
async function removeConnection(
  tx: DatabaseExecutor,
  dependencies: KelpieConnectionServiceDependencies,
  caller: Caller,
  workspace: ScopedWorkspace,
): Promise<KelpieOutcome<null>> {
  const role = await lockActorForShare(tx, workspace.id, caller.actor)

  if (role === null) {
    return refused('not_found')
  }

  if (role !== 'owner') {
    return refused('forbidden')
  }

  const [existing] = await tx.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, workspace.id)).for('update')

  if (existing === undefined || existing.sealedKey === null) {
    return ok(null)
  }

  await tx
    .update(kelpieConnection)
    .set({
      sealedKey: null,
      keyLastFour: null,
      status: 'disconnected',
      kelpieWorkspaceId: null,
      kelpieWorkspaceName: null,
      lastFailure: null,
      lastCheckedAt: null,
      updatedAt: dependencies.now(),
    })
    .where(eq(kelpieConnection.workspaceId, workspace.id))

  await recordAuditEntry(drizzleAuditWriter(tx), {
    action: 'kelpie_connection.removed',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: workspace.id,
    targetId: workspace.id,
    details: {},
  })

  dependencies.logger.info('kelpie: connection removed', { workspaceId: workspace.id, by: actorId(caller.actor) })

  return ok(null)
}

/** Whether `apiKey` is the key sealed in `sealed`. A value that will not open is not the same key. */
function keyMatches(cipher: SecretCipher, sealed: string, workspaceId: string, apiKey: string): boolean {
  try {
    return cipher.open(sealed, workspaceId) === apiKey
  } catch (error: unknown) {
    if (error instanceof SecretOpenError) {
      return false
    }

    throw error
  }
}

/**
 * Runs the check on a saved key and records the result. The update only
 * applies while the saved key is still the one checked, so a result for an
 * old key cannot overwrite the status of a newer one.
 */
async function checkAndRecord(dependencies: KelpieConnectionServiceDependencies, saved: SavedKey): Promise<void> {
  const check = await checkStored(dependencies, saved)
  const now = dependencies.now()

  const changes: Partial<typeof kelpieConnection.$inferInsert> =
    check.kind === 'working'
      ? {
          status: 'working',
          kelpieWorkspaceId: check.workspace.id,
          kelpieWorkspaceName: check.workspace.name,
          lastFailure: null,
          lastCheckedAt: now,
          updatedAt: now,
        }
      : { status: 'failing', lastFailure: check.failure, lastCheckedAt: now, updatedAt: now }

  const recorded = await dependencies.db
    .update(kelpieConnection)
    .set(changes)
    .where(and(eq(kelpieConnection.workspaceId, saved.workspaceId), eq(kelpieConnection.sealedKey, saved.sealedKey)))
    .returning({ workspaceId: kelpieConnection.workspaceId })

  dependencies.logger.info('kelpie: check recorded', {
    workspaceId: saved.workspaceId,
    status: check.kind,
    failure: check.kind === 'failing' ? check.failure : null,
    recorded: recorded.length === 1,
  })
}

async function checkStored(dependencies: KelpieConnectionServiceDependencies, saved: SavedKey): Promise<KelpieCheck> {
  let apiKey: string

  try {
    apiKey = dependencies.cipher.open(saved.sealedKey, saved.workspaceId)
  } catch (error: unknown) {
    // A saved key that will not open is a failed check: the owner must connect again. Anything else is a bug.
    if (error instanceof SecretOpenError) {
      return { kind: 'failing', failure: 'key_unreadable' }
    }

    throw error
  }

  return dependencies.client.check(saved.baseUrl, apiKey)
}
