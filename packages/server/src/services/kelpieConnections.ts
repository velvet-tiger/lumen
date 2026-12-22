import { and, eq, inArray, lt, or } from 'drizzle-orm'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { actorId, auditActorOf } from '../actor.ts'
import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { KELPIE_KEY_LAST_FOUR_LENGTH, kelpieConnection } from '../db/schema/index.ts'
import type { KelpieConnectionStatus, KelpieWebhookStatus } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope, withinScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { kelpieOriginOf } from '../kelpie/kelpieAddress.ts'
import { KELPIE_FAILURE_MESSAGES, KELPIE_FAILURES, KELPIE_WEBHOOK_EVENTS } from '../kelpie/kelpieClient.ts'
import type { KelpieCheck, KelpieClient, KelpieFailure, KelpieWorkspace } from '../kelpie/kelpieClient.ts'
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
 *
 * A check that finds the key working also registers Lumen's webhook in
 * Kelpie, when none is held (VEL-562, ADR-0028). It first deletes any webhook
 * in Kelpie already pointing at Lumen's address, because Kelpie gives out a
 * webhook's secret only once: a webhook whose secret Lumen lost is no use. So
 * a registration that failed half way is safe to run again. The secret is
 * sealed like the key, and never leaves this service either. A key without
 * `webhooks:write` keeps reads working, and the webhook shows as failing.
 *
 * A changed key or address, or a disconnect, removes the held webhook: its
 * row is cleared with an audit entry, then the webhook is deleted in Kelpie
 * with the old key, best effort. A failed delete is logged; the next
 * registration in that Kelpie workspace deletes it, as it points at Lumen's
 * address.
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
  /** Whether Kelpie tells Lumen when items change (VEL-562). Never the webhook's secret. A registration under way shows as none. */
  readonly webhookStatus: KelpieWebhookViewStatus
  /** The message for the last failed webhook registration. Null unless the webhook is failing. */
  readonly webhookFailure: string | null
}

/** The webhook states an owner sees. A claim is internal, and lasts only while a check talks to Kelpie. */
export type KelpieWebhookViewStatus = Exclude<KelpieWebhookStatus, 'registering'>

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
  /** Lumen's public origin (BETTER_AUTH_URL). Kelpie sends webhook deliveries to a path under it. */
  readonly publicOrigin: string
}

/** Where Kelpie delivers one Lumen workspace's webhook events. The route serves `/v1/kelpie/webhooks/:workspaceId`. */
export function kelpieWebhookPath(workspaceId: string): string {
  return `/v1/kelpie/webhooks/${encodeURIComponent(workspaceId)}`
}

/** The webhook's full address in Kelpie. Lumen finds its own webhooks in Kelpie by this address. Pure. */
export function kelpieWebhookUrl(publicOrigin: string, workspaceId: string): string {
  return `${publicOrigin.replace(/\/+$/u, '')}${kelpieWebhookPath(workspaceId)}`
}

/** The sealing context of a workspace's webhook secret. Not the key's context, so a sealed key and a sealed secret cannot stand in for each other. */
export function kelpieWebhookSecretContext(workspaceId: string): string {
  return `kelpie-webhook:${workspaceId}`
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

/** A webhook whose row was cleared, still to delete in Kelpie with the key that registered it. */
interface RetiredWebhook {
  readonly workspaceId: string
  readonly baseUrl: string
  readonly sealedKey: string
  readonly kelpieWebhookId: string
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

  if (saved.value.retired !== null) {
    await deleteRetiredWebhook(dependencies, saved.value.retired)
  }

  await checkAndRecord(dependencies, caller, saved.value.key)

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

  await checkAndRecord(dependencies, caller, { workspaceId: workspace.id, baseUrl: stored.baseUrl, sealedKey: stored.sealedKey })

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

  if (removed.value !== null) {
    await deleteRetiredWebhook(dependencies, removed.value)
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
  webhookStatus: 'none',
  webhookFailure: null,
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
    webhookStatus: row.webhookStatus === 'registering' ? 'none' : row.webhookStatus,
    webhookFailure: row.webhookStatus === 'failing' ? lastErrorOf(row.webhookLastFailure) : null,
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
): Promise<KelpieOutcome<{ readonly key: SavedKey; readonly retired: RetiredWebhook | null }>> {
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
  // A new key or address may reach another Kelpie workspace, so the held webhook goes, and the next working check registers one.
  const retired = keyReplaced || baseUrlChanged ? retiredWebhookOf(existing) : null
  const webhook = retired === null ? keptWebhookOf(existing, keyReplaced || baseUrlChanged) : NO_WEBHOOK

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
    ...webhook,
    updatedAt: dependencies.now(),
  }

  await tx.insert(kelpieConnection).values(values).onConflictDoUpdate({ target: kelpieConnection.workspaceId, set: values })

  const writer = drizzleAuditWriter(tx)
  const actor = auditActorOf(caller.actor)

  if (retired !== null) {
    await recordAuditEntry(writer, {
      action: 'kelpie_connection.webhook_removed',
      actor,
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: workspace.id,
      details: { kelpieWebhookId: retired.kelpieWebhookId, reason: 'connection_changed' },
    })
  }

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

  return ok({ key: { workspaceId: workspace.id, baseUrl: connect.origin, sealedKey }, retired })
}

/** The webhook columns with no webhook held. */
const NO_WEBHOOK = { kelpieWebhookId: null, sealedWebhookSecret: null, webhookStatus: 'none', webhookLastFailure: null, webhookClaimedAt: null } as const satisfies Partial<typeof kelpieConnection.$inferInsert>

/** The held webhook, to delete in Kelpie with the key that registered it, or null when none is held. Pure. */
function retiredWebhookOf(existing: StoredConnection | undefined): RetiredWebhook | null {
  if (existing === undefined || existing.sealedKey === null || existing.webhookStatus !== 'registered' || existing.kelpieWebhookId === null) {
    return null
  }

  return { workspaceId: existing.workspaceId, baseUrl: existing.baseUrl, sealedKey: existing.sealedKey, kelpieWebhookId: existing.kelpieWebhookId }
}

/**
 * The webhook columns a save keeps. With the same key and address, the held
 * state stays as it is. A changed connection with no webhook held starts again
 * from none, so an old failure does not outlive the key it was about. Pure.
 */
function keptWebhookOf(existing: StoredConnection | undefined, changed: boolean): Partial<typeof kelpieConnection.$inferInsert> {
  if (existing === undefined || existing.sealedKey === null || changed) {
    return NO_WEBHOOK
  }

  return {
    kelpieWebhookId: existing.kelpieWebhookId,
    sealedWebhookSecret: existing.sealedWebhookSecret,
    webhookStatus: existing.webhookStatus,
    webhookLastFailure: existing.webhookLastFailure,
    webhookClaimedAt: existing.webhookClaimedAt,
  }
}

/** Clears the saved key in its own transaction, with its audit entry. A connection with no key changes nothing and writes nothing. */
async function removeConnection(
  tx: DatabaseExecutor,
  dependencies: KelpieConnectionServiceDependencies,
  caller: Caller,
  workspace: ScopedWorkspace,
): Promise<KelpieOutcome<RetiredWebhook | null>> {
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

  const retired = retiredWebhookOf(existing)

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
      ...NO_WEBHOOK,
      updatedAt: dependencies.now(),
    })
    .where(eq(kelpieConnection.workspaceId, workspace.id))

  if (retired !== null) {
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'kelpie_connection.webhook_removed',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: workspace.id,
      details: { kelpieWebhookId: retired.kelpieWebhookId, reason: 'disconnected' },
    })
  }

  await recordAuditEntry(drizzleAuditWriter(tx), {
    action: 'kelpie_connection.removed',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: workspace.id,
    targetId: workspace.id,
    details: {},
  })

  dependencies.logger.info('kelpie: connection removed', { workspaceId: workspace.id, by: actorId(caller.actor) })

  return ok(retired)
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
async function checkAndRecord(dependencies: KelpieConnectionServiceDependencies, caller: Caller, saved: SavedKey): Promise<void> {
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

  if (check.kind === 'working' && recorded.length === 1) {
    await keepWebhook(dependencies, caller, saved)
  }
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

/** The saved key, opened, or null when it will not open. A check has just opened it, so null is rare: the key changed meanwhile. */
function openKey(dependencies: KelpieConnectionServiceDependencies, sealedKey: string, workspaceId: string): string | null {
  try {
    return dependencies.cipher.open(sealedKey, workspaceId)
  } catch (error: unknown) {
    // A key that will not open cannot register or delete anything. The check reports it.
    if (error instanceof SecretOpenError) {
      return null
    }

    throw error
  }
}

/** How long a registration claim holds. A claim older than this belongs to a check that died, and the next working check takes it over. */
export const KELPIE_WEBHOOK_CLAIM_MS = 2 * 60_000

/** Why a held webhook is replaced. Each is a `webhook_removed` reason. */
type WebhookReplacement = 'not_in_kelpie' | 'address_changed' | 'secret_unreadable'

/** The registered webhook a check found it must replace. */
interface ReplacedWebhook {
  readonly kelpieWebhookId: string
  readonly reason: WebhookReplacement
}

/**
 * Makes sure the workspace holds a webhook Kelpie still sends to, after a
 * check found the saved key working (ADR-0028). Runs after the check's result
 * is saved, with no transaction open while Kelpie answers.
 *
 * A held webhook is confirmed first: its secret must open, and Kelpie must
 * still have it at Lumen's address. Either failing replaces it. When Kelpie
 * cannot answer, the held state is left alone. A registration starts by
 * claiming the row, so two checks never register at once; the one that loses
 * the claim stops without calling Kelpie.
 */
async function keepWebhook(dependencies: KelpieConnectionServiceDependencies, caller: Caller, saved: SavedKey): Promise<void> {
  const [row] = await dependencies.db.select().from(kelpieConnection).where(eq(kelpieConnection.workspaceId, saved.workspaceId))

  if (row === undefined || row.sealedKey !== saved.sealedKey || row.status !== 'working') {
    return
  }

  const apiKey = openKey(dependencies, saved.sealedKey, saved.workspaceId)

  if (apiKey === null) {
    return
  }

  let replaced: ReplacedWebhook | null = null

  if (row.webhookStatus === 'registered' && row.kelpieWebhookId !== null && row.sealedWebhookSecret !== null) {
    const replacement = await replacementOf(dependencies, saved, apiKey, { kelpieWebhookId: row.kelpieWebhookId, sealedSecret: row.sealedWebhookSecret })

    if (replacement === null) {
      return
    }

    replaced = { kelpieWebhookId: row.kelpieWebhookId, reason: replacement }
  }

  const claim = await dependencies.db.transaction((tx) => claimRegistration(tx, dependencies, caller, saved, replaced))

  if (claim === null) {
    dependencies.logger.info('kelpie: webhook registration already claimed', { workspaceId: saved.workspaceId })
    return
  }

  // A webhook at an old address is not found by the delete at the current one, so it goes by id. Best effort.
  if (replaced?.reason === 'address_changed') {
    await deleteWebhookBestEffort(dependencies, { workspaceId: saved.workspaceId, baseUrl: saved.baseUrl, apiKey, kelpieWebhookId: replaced.kelpieWebhookId })
  }

  await registerClaimed(dependencies, caller, { ...saved, claimedAt: claim }, apiKey)
}

/**
 * Why the held webhook must be replaced, or null to keep it. Null also when
 * Kelpie cannot answer: a webhook Lumen cannot confirm is not thrown away.
 */
async function replacementOf(
  dependencies: KelpieConnectionServiceDependencies,
  saved: SavedKey,
  apiKey: string,
  held: { readonly kelpieWebhookId: string; readonly sealedSecret: string },
): Promise<WebhookReplacement | null> {
  try {
    dependencies.cipher.open(held.sealedSecret, kelpieWebhookSecretContext(saved.workspaceId))
  } catch (error: unknown) {
    // A secret that will not open cannot verify a delivery: the encryption key changed. Anything else is a bug.
    if (error instanceof SecretOpenError) {
      return 'secret_unreadable'
    }

    throw error
  }

  const read = await dependencies.client.getWebhook(saved.baseUrl, apiKey, held.kelpieWebhookId)
  const fields = { workspaceId: saved.workspaceId, kelpieWebhookId: held.kelpieWebhookId, result: read.kind }

  if (read.kind === 'failing') {
    dependencies.logger.warn('kelpie: held webhook not confirmed, kept as it is', { ...fields, failure: read.failure })
    return null
  }

  if (read.kind === 'not_found') {
    dependencies.logger.info('kelpie: held webhook gone from Kelpie', fields)
    return 'not_in_kelpie'
  }

  return read.webhook.url === kelpieWebhookUrl(dependencies.publicOrigin, saved.workspaceId) ? null : 'address_changed'
}

/**
 * Claims the registration for one check, or answers null when it may not
 * register. From none or failing, or from a claim that has gone stale, or
 * from the registered webhook the check is replacing, by its id. A replaced
 * webhook is cleared and its removal audited in the same transaction.
 * Returns the claim's time, which the rest of the registration names.
 */
async function claimRegistration(
  tx: DatabaseExecutor,
  dependencies: KelpieConnectionServiceDependencies,
  caller: Caller,
  saved: SavedKey,
  replaced: ReplacedWebhook | null,
): Promise<Date | null> {
  const claimedAt = dependencies.now()
  const stale = new Date(claimedAt.getTime() - KELPIE_WEBHOOK_CLAIM_MS)
  const claimable =
    replaced === null
      ? or(
          inArray(kelpieConnection.webhookStatus, ['none', 'failing']),
          and(eq(kelpieConnection.webhookStatus, 'registering'), lt(kelpieConnection.webhookClaimedAt, stale)),
        )
      : and(eq(kelpieConnection.webhookStatus, 'registered'), eq(kelpieConnection.kelpieWebhookId, replaced.kelpieWebhookId))
  const claimed = await tx
    .update(kelpieConnection)
    .set({ ...NO_WEBHOOK, webhookStatus: 'registering', webhookClaimedAt: claimedAt })
    .where(and(eq(kelpieConnection.workspaceId, saved.workspaceId), eq(kelpieConnection.sealedKey, saved.sealedKey), eq(kelpieConnection.status, 'working'), claimable))
    .returning({ workspaceId: kelpieConnection.workspaceId })

  if (claimed.length === 0) {
    return null
  }

  if (replaced !== null) {
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'kelpie_connection.webhook_removed',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: saved.workspaceId,
      targetId: saved.workspaceId,
      details: { kelpieWebhookId: replaced.kelpieWebhookId, reason: replaced.reason },
    })
  }

  return claimedAt
}

/** A saved key with the registration claim a check holds. */
interface ClaimedKey extends SavedKey {
  readonly claimedAt: Date
}

/**
 * Registers Lumen's webhook under a claim. Deletes any webhook already at
 * Lumen's address first, so a retry never leaves two. Every outcome is saved
 * only while the claim is still this check's.
 */
async function registerClaimed(dependencies: KelpieConnectionServiceDependencies, caller: Caller, claimed: ClaimedKey, apiKey: string): Promise<void> {
  const url = kelpieWebhookUrl(dependencies.publicOrigin, claimed.workspaceId)
  const cleared = await deleteWebhooksAt(dependencies, claimed, apiKey, url)

  if (cleared !== null) {
    await recordWebhookFailure(dependencies, claimed, cleared)
    return
  }

  const created = await dependencies.client.createWebhook(claimed.baseUrl, apiKey, { url, events: KELPIE_WEBHOOK_EVENTS })

  if (created.kind === 'failing') {
    await recordWebhookFailure(dependencies, claimed, created.failure)
    return
  }

  const sealedSecret = dependencies.cipher.seal(created.webhook.secret, kelpieWebhookSecretContext(claimed.workspaceId))
  const kept = await dependencies.db.transaction((tx) => saveRegisteredWebhook(tx, caller, claimed, { kelpieWebhookId: created.webhook.id, sealedSecret }))

  dependencies.logger.info('kelpie: webhook registered', { workspaceId: claimed.workspaceId, kelpieWebhookId: created.webhook.id, kept })

  // The key changed, or the claim was taken over, while Kelpie answered. This webhook's secret is not kept, so it is deleted.
  if (!kept) {
    await deleteWebhookBestEffort(dependencies, { workspaceId: claimed.workspaceId, baseUrl: claimed.baseUrl, apiKey, kelpieWebhookId: created.webhook.id })
  }
}

/** The row's conditions while a check's claim still holds: the same key, and the claim taken at the same time. */
function claimHolds(claimed: ClaimedKey) {
  return and(
    eq(kelpieConnection.workspaceId, claimed.workspaceId),
    eq(kelpieConnection.sealedKey, claimed.sealedKey),
    eq(kelpieConnection.webhookStatus, 'registering'),
    eq(kelpieConnection.webhookClaimedAt, claimed.claimedAt),
  )
}

/** Deletes every webhook in Kelpie at Lumen's address. Null when that worked, or the failure that stopped it. */
async function deleteWebhooksAt(dependencies: KelpieConnectionServiceDependencies, saved: SavedKey, apiKey: string, url: string): Promise<KelpieFailure | null> {
  const listed = await dependencies.client.listWebhooks(saved.baseUrl, apiKey)

  if (listed.kind === 'failing') {
    return listed.failure
  }

  for (const webhook of listed.webhooks.filter((candidate) => candidate.url === url)) {
    const deleted = await dependencies.client.deleteWebhook(saved.baseUrl, apiKey, webhook.id)

    dependencies.logger.info('kelpie: stale webhook deleted', { workspaceId: saved.workspaceId, kelpieWebhookId: webhook.id, result: deleted.kind })

    if (deleted.kind === 'failing') {
      return deleted.failure
    }
  }

  return null
}

/** Saves a registered webhook with its audit entry, while the check's claim still holds. True when it was saved. */
async function saveRegisteredWebhook(
  tx: DatabaseExecutor,
  caller: Caller,
  saved: ClaimedKey,
  webhook: { readonly kelpieWebhookId: string; readonly sealedSecret: string },
): Promise<boolean> {
  const updated = await tx
    .update(kelpieConnection)
    .set({ kelpieWebhookId: webhook.kelpieWebhookId, sealedWebhookSecret: webhook.sealedSecret, webhookStatus: 'registered', webhookLastFailure: null, webhookClaimedAt: null })
    .where(and(claimHolds(saved), eq(kelpieConnection.status, 'working')))
    .returning({ workspaceId: kelpieConnection.workspaceId })

  if (updated.length === 0) {
    return false
  }

  await recordAuditEntry(drizzleAuditWriter(tx), {
    action: 'kelpie_connection.webhook_registered',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: saved.workspaceId,
    targetId: saved.workspaceId,
    details: { kelpieWebhookId: webhook.kelpieWebhookId },
  })

  return true
}

/** Saves why a registration failed, while the check's claim still holds. No audit entry, as for a failed check. */
async function recordWebhookFailure(dependencies: KelpieConnectionServiceDependencies, saved: ClaimedKey, failure: KelpieFailure): Promise<void> {
  const recorded = await dependencies.db
    .update(kelpieConnection)
    .set({ webhookStatus: 'failing', webhookLastFailure: failure, webhookClaimedAt: null })
    .where(claimHolds(saved))
    .returning({ workspaceId: kelpieConnection.workspaceId })

  dependencies.logger.info('kelpie: webhook registration failed', { workspaceId: saved.workspaceId, failure, recorded: recorded.length === 1 })
}

/** Deletes a webhook whose row was cleared, with the key that registered it. Best effort: a failure is logged, and the next registration deletes it by address. */
async function deleteRetiredWebhook(dependencies: KelpieConnectionServiceDependencies, retired: RetiredWebhook): Promise<void> {
  const apiKey = openKey(dependencies, retired.sealedKey, retired.workspaceId)

  if (apiKey === null) {
    dependencies.logger.warn('kelpie: retired webhook not deleted, the old key will not open', { workspaceId: retired.workspaceId, kelpieWebhookId: retired.kelpieWebhookId })
    return
  }

  await deleteWebhookBestEffort(dependencies, { workspaceId: retired.workspaceId, baseUrl: retired.baseUrl, apiKey, kelpieWebhookId: retired.kelpieWebhookId })
}

async function deleteWebhookBestEffort(
  dependencies: KelpieConnectionServiceDependencies,
  webhook: { readonly workspaceId: string; readonly baseUrl: string; readonly apiKey: string; readonly kelpieWebhookId: string },
): Promise<void> {
  const deleted = await dependencies.client.deleteWebhook(webhook.baseUrl, webhook.apiKey, webhook.kelpieWebhookId)
  const fields = { workspaceId: webhook.workspaceId, kelpieWebhookId: webhook.kelpieWebhookId, result: deleted.kind, failure: deleted.kind === 'failing' ? deleted.failure : null }

  if (deleted.kind === 'failing') {
    dependencies.logger.warn('kelpie: webhook not deleted', fields)
  } else {
    dependencies.logger.info('kelpie: webhook deleted', fields)
  }
}
