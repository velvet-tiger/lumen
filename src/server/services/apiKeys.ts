import { randomInt, randomUUID } from 'node:crypto'

import { defaultKeyHasher } from '@better-auth/api-key'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

import type { ApiKeyPrincipal, Caller } from '../actor.ts'
import { auditActorOf } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { API_KEY_PREFIX } from '../auth/apiKeyPlugin.ts'
import type { Authenticator } from '../auth/createAuth.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import { API_KEY_LAST_FOUR_LENGTH, API_KEY_ROLES } from '../db/schema/apiKeys.ts'
import type { ApiKeyRole } from '../db/schema/apiKeys.ts'
import { workspaceApiKey } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace } from '../db/workspaceScope.ts'
import { lockMembershipForShare } from '../db/workspaceWrites.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { visibleNameSchema } from '../records/textRules.ts'

/**
 * Workspace API keys (LIT-36, plan §3 and §7.4, ADR-0014).
 *
 * A key belongs to a workspace and acts with an editor or viewer role there.
 * Only an owner creates, lists and revokes keys, and a key cannot manage keys:
 * every key-management call made by a key is `forbidden`, in this service as
 * well as in the routes. The secret is shown once, at creation. Lumen keeps
 * only the plugin's hash and the last four characters.
 *
 * Revoking disables a key and keeps its row, so the access review (LIT-46)
 * still sees it and its last use. A disabled key is refused on its next check.
 *
 * Every change commits with its audit entry (LIT-13). The first request a key
 * authenticates writes one `api_key.first_used` entry, in the statement that
 * sets `first_used_at`, so concurrent first requests write one between them.
 */

export const API_KEY_NAME_MAX_CHARACTERS = 80

export type ApiKeyRefusal = 'not_found' | 'forbidden' | 'invalid_input'

export interface ApiKeyRefused {
  readonly kind: 'refused'
  readonly refusal: ApiKeyRefusal
  readonly issues: readonly RecordIssue[]
}

export type ApiKeyOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | ApiKeyRefused

/** A key as its workspace's owner sees it. Never the secret or its hash. */
export interface ApiKeyView {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly role: ApiKeyRole
  readonly status: 'active' | 'revoked'
  /** The prefix and the last four characters, so a person can tell keys apart. */
  readonly display: string
  readonly createdAt: Date
  readonly lastUsedAt: Date | null
  readonly firstUsedAt: Date | null
}

export interface NewApiKey {
  readonly key: ApiKeyView
  /** The whole key. Shown once, then never again. */
  readonly secret: string
}

/** What a request's secret proves: a live key, or nothing. */
export type ApiKeyAuthentication = { readonly kind: 'valid'; readonly key: ApiKeyPrincipal } | { readonly kind: 'refused' }

export interface ApiKeyService {
  /** The workspace's keys, newest first, including revoked ones. Owners only. */
  readonly list: (caller: Caller, workspaceSlug: string) => Promise<ApiKeyOutcome<readonly ApiKeyView[]>>
  /** Creates a key. Owners only. The secret comes back here and nowhere else. */
  readonly create: (caller: Caller, workspaceSlug: string, input: unknown) => Promise<ApiKeyOutcome<NewApiKey>>
  /** Disables a key. Owners only. Revoking a revoked key changes nothing and records nothing. */
  readonly revoke: (caller: Caller, workspaceSlug: string, keyId: string) => Promise<ApiKeyOutcome<ApiKeyView>>
  /** Checks a secret on a request. Refuses a key that is disabled, deleted or unknown. */
  readonly authenticate: (secret: string) => Promise<ApiKeyAuthentication>
}

export interface ApiKeyServiceDependencies {
  readonly db: Database
  readonly auth: Pick<Authenticator, 'verifyApiKey'>
  readonly now: () => Date
}

const apiKeyRoleSchema = z.enum(API_KEY_ROLES)

const createInputSchema = z
  .object({
    name: visibleNameSchema(API_KEY_NAME_MAX_CHARACTERS),
    role: apiKeyRoleSchema,
  })
  .strict()

function refused(refusal: ApiKeyRefusal, issues: readonly RecordIssue[] = []): ApiKeyRefused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** The owner's workspace, once `reachAsOwner` has checked the caller may manage its keys. */
interface OwnedWorkspace {
  readonly kind: 'owned'
  readonly workspace: ScopedWorkspace
  readonly accountId: string
}

type Row = typeof workspaceApiKey.$inferSelect

function toView(row: Row): ApiKeyView {
  // The plugin's name column is nullable, but this service always writes one. The
  // role and last four are set before the creating transaction commits, so a
  // committed row has both.
  if (row.name === null || row.role === null || row.lastFour === null) {
    throw new Error(`workspace_api_key ${row.id} is missing its name, role or last four, which key creation always sets`)
  }

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    role: apiKeyRoleSchema.parse(row.role),
    status: row.enabled ? 'active' : 'revoked',
    display: `${API_KEY_PREFIX}…${row.lastFour}`,
    createdAt: row.createdAt,
    lastUsedAt: row.lastRequest,
    firstUsedAt: row.firstUsedAt,
  }
}

/**
 * The workspace, if the caller can reach it as an account, and whether it is
 * owned by that account. A key is always refused before this runs.
 */
async function reachAsOwner(dependencies: ApiKeyServiceDependencies, caller: Caller, workspaceSlug: string): Promise<OwnedWorkspace | ApiKeyRefused> {
  // A key manages no keys, so only a signed-in person gets past this line.
  if (caller.actor.kind !== 'account') {
    return refused('forbidden')
  }

  const accountId = caller.actor.account.id
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  return workspace.role === 'owner' ? { kind: 'owned', workspace, accountId } : refused('forbidden')
}

async function listKeys(dependencies: ApiKeyServiceDependencies, caller: Caller, workspaceSlug: string): Promise<ApiKeyOutcome<readonly ApiKeyView[]>> {
  const reached = await reachAsOwner(dependencies, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const rows = await dependencies.db
    .select()
    .from(workspaceApiKey)
    .where(eq(workspaceApiKey.workspaceId, reached.workspace.id))
    .orderBy(desc(workspaceApiKey.createdAt), desc(workspaceApiKey.id))

  return ok(rows.map(toView))
}

/** The first characters of a key the plugin stores as its start, the same count it uses. */
const START_CHARACTERS = 6

/** Letters only, as the plugin's own key generator uses, so a key is safe in a header and in a log. */
const SECRET_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** The plugin's default key length. A key is the prefix and this many letters. */
const SECRET_LENGTH = 64

/**
 * A new secret. Lumen generates it and inserts the row itself: the plugin's
 * create call writes outside the transaction that holds the audit entry, and
 * the Better Auth adapter drops fields the plugin does not know, such as the
 * role (ADR-0014). The plugin still hashes the secret, and checks it on each request.
 */
function newSecret(): string {
  const letters = Array.from({ length: SECRET_LENGTH }, () => SECRET_ALPHABET.charAt(randomInt(SECRET_ALPHABET.length)))

  return `${API_KEY_PREFIX}${letters.join('')}`
}

async function createKey(dependencies: ApiKeyServiceDependencies, caller: Caller, workspaceSlug: string, input: unknown): Promise<ApiKeyOutcome<NewApiKey>> {
  const parsed = createInputSchema.safeParse(input)

  if (!parsed.success) {
    return refused('invalid_input', toRecordIssues(parsed.error, null))
  }

  const reached = await reachAsOwner(dependencies, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const { name } = parsed.data
  const { workspace, accountId } = reached
  const secret = newSecret()
  const hashed = await defaultKeyHasher(secret)
  const id = randomUUID()

  const outcome = await dependencies.db.transaction(async (tx): Promise<ApiKeyOutcome<ApiKeyView>> => {
    // The owner's membership is locked for share, so a demotion waits for this create.
    const memberRole = await lockMembershipForShare(tx, workspace.id, accountId)

    if (memberRole !== 'owner') {
      return refused(memberRole === null ? 'not_found' : 'forbidden')
    }

    const now = dependencies.now()
    const [row] = await tx
      .insert(workspaceApiKey)
      .values({
        id,
        name,
        role: parsed.data.role,
        lastFour: secret.slice(-API_KEY_LAST_FOUR_LENGTH),
        start: secret.slice(0, START_CHARACTERS),
        prefix: API_KEY_PREFIX,
        key: hashed,
        workspaceId: workspace.id,
        enabled: true,
        // Lumen sets no per-key limit. Limits per credential are LIT-43.
        rateLimitEnabled: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    if (row === undefined) {
      throw new Error(`API key ${id} was not inserted`)
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.created',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: id,
      details: { role: parsed.data.role },
    })

    return ok(toView(row))
  })

  if (outcome.kind === 'refused') {
    return outcome
  }

  return ok({ key: outcome.value, secret })
}

async function revokeKey(dependencies: ApiKeyServiceDependencies, caller: Caller, workspaceSlug: string, keyId: string): Promise<ApiKeyOutcome<ApiKeyView>> {
  const reached = await reachAsOwner(dependencies, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const workspaceId = reached.workspace.id

  return dependencies.db.transaction(async (tx): Promise<ApiKeyOutcome<ApiKeyView>> => {
    // The owner's membership is locked for share, so a demotion waits for this revoke.
    const role = await lockMembershipForShare(tx, workspaceId, reached.accountId)

    if (role !== 'owner') {
      return refused(role === null ? 'not_found' : 'forbidden')
    }

    const [row] = await tx
      .select()
      .from(workspaceApiKey)
      .where(and(eq(workspaceApiKey.id, keyId), eq(workspaceApiKey.workspaceId, workspaceId)))
      .for('update')

    if (row === undefined) {
      return refused('not_found')
    }

    if (!row.enabled) {
      return ok(toView(row))
    }

    const [revoked] = await tx
      .update(workspaceApiKey)
      .set({ enabled: false, updatedAt: dependencies.now() })
      .where(eq(workspaceApiKey.id, keyId))
      .returning()

    if (revoked === undefined) {
      throw new Error(`API key ${keyId} was locked but could not be disabled`)
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.revoked',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId,
      targetId: keyId,
      details: {},
    })

    return ok(toView(revoked))
  })
}

/**
 * Records the first request a key authenticates. The update only matches a key
 * whose `first_used_at` is still null, so of several concurrent first requests
 * one writes the entry, and the rest find nothing to change.
 */
async function recordFirstUse(dependencies: ApiKeyServiceDependencies, principal: ApiKeyPrincipal): Promise<void> {
  await dependencies.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(workspaceApiKey)
      .set({ firstUsedAt: dependencies.now() })
      .where(and(eq(workspaceApiKey.id, principal.keyId), isNull(workspaceApiKey.firstUsedAt)))
      .returning({ id: workspaceApiKey.id })

    if (claimed === undefined) {
      return
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.first_used',
      actor: auditActorOf({ kind: 'api_key', key: principal }),
      surface: 'api',
      workspaceId: principal.workspaceId,
      targetId: principal.keyId,
      details: {},
    })
  })
}

async function authenticate(dependencies: ApiKeyServiceDependencies, secret: string): Promise<ApiKeyAuthentication> {
  const check = await dependencies.auth.verifyApiKey(secret)

  if (check.kind === 'refused') {
    return { kind: 'refused' }
  }

  // The plugin checks the secret. Lumen checks the row too, so a key disabled
  // a moment ago is refused without waiting on the plugin's answer.
  const [row] = await dependencies.db
    .select()
    .from(workspaceApiKey)
    .where(
      and(
        eq(workspaceApiKey.id, check.keyId),
        eq(workspaceApiKey.workspaceId, check.workspaceId),
        eq(workspaceApiKey.enabled, true),
      ),
    )

  // A row with no role is one whose creating transaction has not committed, which
  // no request can see. It is refused anyway, so a missing role never grants access.
  if (row === undefined || row.role === null) {
    return { kind: 'refused' }
  }

  const principal: ApiKeyPrincipal = { keyId: row.id, workspaceId: row.workspaceId, role: apiKeyRoleSchema.parse(row.role) }

  if (row.firstUsedAt === null) {
    await recordFirstUse(dependencies, principal)
  }

  return { kind: 'valid', key: principal }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createApiKeyService(dependencies: ApiKeyServiceDependencies): ApiKeyService {
  return {
    list: (caller, workspaceSlug) => listKeys(dependencies, caller, workspaceSlug),
    create: (caller, workspaceSlug, input) => createKey(dependencies, caller, workspaceSlug, input),
    revoke: (caller, workspaceSlug, keyId) => revokeKey(dependencies, caller, workspaceSlug, keyId),
    authenticate: (secret) => authenticate(dependencies, secret),
  }
}
