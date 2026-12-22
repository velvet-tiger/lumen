import { randomInt, randomUUID } from 'node:crypto'

import { defaultKeyHasher } from '@better-auth/api-key'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

import type { ApiKeyPrincipal, Caller } from '../actor.ts'
import { auditActorOf } from '../actor.ts'
import type { AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { API_KEY_PREFIX } from '../auth/apiKeyPlugin.ts'
import type { Authenticator } from '../auth/createAuth.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { API_KEY_LAST_FOUR_LENGTH, API_KEY_ROLES, apiKeyTable, user, workspaceMember } from '../db/schema/index.ts'
import type { ApiKeyRole } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace } from '../db/workspaceScope.ts'
import { lockMembershipForShare } from '../db/workspaceWrites.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { visibleNameSchema } from '../records/textRules.ts'
import { assessSession } from './session.ts'
import type { SessionAccessRules } from './session.ts'

/**
 * A person's API keys (VEL-542, ADR-0015).
 *
 * A key belongs to the person who made it. It acts for that person in every
 * workspace they are in, at the lower of the key's role and the person's role
 * there. Any signed-in person makes and revokes their own keys. An owner of a
 * workspace also sees and revokes the keys of that workspace's members. A key
 * cannot manage keys: every key-management call made by a key is `forbidden`,
 * here as well as in the routes.
 *
 * The secret is shown once, at creation. Lumen keeps the plugin's hash and the
 * last four characters. Revoking disables a key and keeps its row, so the access
 * review (VEL-552) still sees it and its last use. A disabled key is refused on
 * its next request.
 *
 * Every change commits with its audit entry (VEL-519). The first request a key
 * authenticates writes one `api_key.first_used` entry, in the statement that
 * sets `first_used_at`, so concurrent first requests write one between them.
 */

export const API_KEY_NAME_MAX_CHARACTERS = 80

export type ApiKeyRefusal = 'not_found' | 'forbidden' | 'invalid_input' | 'no_workspace'

export interface ApiKeyRefused {
  readonly kind: 'refused'
  readonly refusal: ApiKeyRefusal
  readonly issues: readonly RecordIssue[]
}

export type ApiKeyOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | ApiKeyRefused

/** A key as its person's list, or a workspace owner's list, shows it. Never the secret or its hash. */
export interface ApiKeyView {
  readonly id: string
  /** The person the key acts for. */
  readonly accountId: string
  readonly personName: string | null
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

/** What a request's secret proves: a live key of a person, or nothing. */
export type ApiKeyAuthentication = { readonly kind: 'valid'; readonly key: ApiKeyPrincipal } | { readonly kind: 'refused' }

export interface ApiKeyService {
  /** The caller's own keys, newest first, revoked ones included. A person only. */
  readonly listMine: (caller: Caller) => Promise<ApiKeyOutcome<readonly ApiKeyView[]>>
  /** Makes a key for the caller. Needs a membership in at least one workspace. */
  readonly createMine: (caller: Caller, input: unknown) => Promise<ApiKeyOutcome<NewApiKey>>
  /** Disables one of the caller's keys. Revoking a revoked key changes nothing and records nothing. */
  readonly revokeMine: (caller: Caller, keyId: string) => Promise<ApiKeyOutcome<ApiKeyView>>
  /** The keys of the workspace's members, for its owner. */
  readonly listForWorkspace: (caller: Caller, workspaceSlug: string) => Promise<ApiKeyOutcome<readonly ApiKeyView[]>>
  /** Disables a key whose person is a member of the workspace, for its owner. */
  readonly revokeInWorkspace: (caller: Caller, workspaceSlug: string, keyId: string) => Promise<ApiKeyOutcome<ApiKeyView>>
  /**
   * Checks a secret on a request. Refuses a key that is disabled, deleted or
   * unknown, and a key whose person may no longer sign in. `surface` is where the
   * request came from, for the first-use audit entry.
   */
  readonly authenticate: (secret: string, surface: AuditSurface) => Promise<ApiKeyAuthentication>
}

export interface ApiKeyServiceDependencies {
  readonly db: Database
  readonly auth: Pick<Authenticator, 'verifyApiKey'>
  /**
   * Who may still sign in: the rules a session cookie is re-checked against
   * on every request. A key acts for its person, so it gets the same check.
   */
  readonly access: SessionAccessRules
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

type Row = typeof apiKeyTable.$inferSelect

/** A key row as a view. `personName` comes from the person's account, read with the row. */
function toView(row: Row, personName: string | null): ApiKeyView {
  // The plugin's name column is nullable, but this service always writes one. The
  // role and last four are set in the insert, so a committed row has both.
  if (row.name === null || row.accountId === null || row.role === null || row.lastFour === null) {
    throw new Error(`api_key ${row.id} is missing its name, person, role or last four, which key creation always sets`)
  }

  return {
    id: row.id,
    accountId: row.accountId,
    personName,
    name: row.name,
    role: apiKeyRoleSchema.parse(row.role),
    status: row.enabled ? 'active' : 'revoked',
    display: `${API_KEY_PREFIX}…${row.lastFour}`,
    createdAt: row.createdAt,
    lastUsedAt: row.lastRequest,
    firstUsedAt: row.firstUsedAt,
  }
}

/** The caller as a signed-in person. A key manages no keys, so only a person gets past this. */
function personOf(caller: Caller): { readonly accountId: string; readonly name: string } | null {
  return caller.actor.kind === 'account' ? { accountId: caller.actor.account.id, name: caller.actor.account.name } : null
}

async function listMine(dependencies: ApiKeyServiceDependencies, caller: Caller): Promise<ApiKeyOutcome<readonly ApiKeyView[]>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  const rows = await dependencies.db
    .select({ key: apiKeyTable, personName: user.name })
    .from(apiKeyTable)
    .leftJoin(user, eq(user.id, apiKeyTable.accountId))
    .where(eq(apiKeyTable.accountId, person.accountId))
    .orderBy(desc(apiKeyTable.createdAt), desc(apiKeyTable.id))

  return ok(rows.map((row) => toView(row.key, row.personName)))
}

/** A new secret: the prefix and letters only, as the plugin's own generator makes them. */
const SECRET_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
const SECRET_LENGTH = 64
const START_CHARACTERS = 6

function newSecret(): string {
  const letters = Array.from({ length: SECRET_LENGTH }, () => SECRET_ALPHABET.charAt(randomInt(SECRET_ALPHABET.length)))

  return `${API_KEY_PREFIX}${letters.join('')}`
}

async function createMine(dependencies: ApiKeyServiceDependencies, caller: Caller, input: unknown): Promise<ApiKeyOutcome<NewApiKey>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  const parsed = createInputSchema.safeParse(input)

  if (!parsed.success) {
    return refused('invalid_input', toRecordIssues(parsed.error, null))
  }

  // A key reaches what its person reaches, so a person with no workspace has no use for one.
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)

  if (scope.workspaces.length === 0) {
    return refused('no_workspace')
  }

  const secret = newSecret()
  const hashed = await defaultKeyHasher(secret)
  const id = randomUUID()
  const { name, role } = parsed.data

  const row = await dependencies.db.transaction(async (tx) => {
    const now = dependencies.now()
    const [inserted] = await tx
      .insert(apiKeyTable)
      .values({
        id,
        name,
        accountId: person.accountId,
        role,
        lastFour: secret.slice(-API_KEY_LAST_FOUR_LENGTH),
        start: secret.slice(0, START_CHARACTERS),
        prefix: API_KEY_PREFIX,
        key: hashed,
        enabled: true,
        // Lumen sets no per-key limit. Limits per credential are VEL-549.
        rateLimitEnabled: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    if (inserted === undefined) {
      throw new Error(`API key ${id} was not inserted`)
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.created',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: null,
      targetId: id,
      details: { role },
    })

    return inserted
  })

  return ok({ key: toView(row, person.name.trim() === '' ? null : person.name), secret })
}

/** The person's name for a key's view, or null when the person has none or the key has no person. */
async function personNameOf(executor: DatabaseExecutor, accountId: string | null): Promise<string | null> {
  if (accountId === null) {
    return null
  }

  const [row] = await executor.select({ name: user.name }).from(user).where(eq(user.id, accountId))

  return row === undefined || row.name.trim() === '' ? null : row.name
}

async function revokeMine(dependencies: ApiKeyServiceDependencies, caller: Caller, keyId: string): Promise<ApiKeyOutcome<ApiKeyView>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  return dependencies.db.transaction(async (tx): Promise<ApiKeyOutcome<ApiKeyView>> => {
    const [row] = await tx
      .select()
      .from(apiKeyTable)
      .where(and(eq(apiKeyTable.id, keyId), eq(apiKeyTable.accountId, person.accountId)))
      .for('update')

    if (row === undefined) {
      return refused('not_found')
    }

    const personName = await personNameOf(tx, row.accountId)

    if (!row.enabled) {
      return ok(toView(row, personName))
    }

    const [revoked] = await tx
      .update(apiKeyTable)
      .set({ enabled: false, updatedAt: dependencies.now() })
      .where(eq(apiKeyTable.id, keyId))
      .returning()

    if (revoked === undefined) {
      throw new Error(`API key ${keyId} was locked but could not be disabled`)
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.revoked',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: null,
      targetId: keyId,
      details: {},
    })

    return ok(toView(revoked, personName))
  })
}

/** The workspace the caller may manage the members' keys of: the caller must be its owner. */
async function reachAsOwner(
  dependencies: ApiKeyServiceDependencies,
  caller: Caller,
  workspaceSlug: string,
): Promise<{ readonly kind: 'owned'; readonly workspace: ScopedWorkspace; readonly accountId: string } | ApiKeyRefused> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  return workspace.role === 'owner' ? { kind: 'owned', workspace, accountId: person.accountId } : refused('forbidden')
}

async function listForWorkspace(dependencies: ApiKeyServiceDependencies, caller: Caller, workspaceSlug: string): Promise<ApiKeyOutcome<readonly ApiKeyView[]>> {
  const reached = await reachAsOwner(dependencies, caller, workspaceSlug)

  if (reached.kind === 'refused') {
    return reached
  }

  const rows = await dependencies.db
    .select({ key: apiKeyTable, personName: user.name })
    .from(apiKeyTable)
    .innerJoin(workspaceMember, and(eq(workspaceMember.userId, apiKeyTable.accountId), eq(workspaceMember.workspaceId, reached.workspace.id)))
    .leftJoin(user, eq(user.id, apiKeyTable.accountId))
    .orderBy(desc(apiKeyTable.createdAt), desc(apiKeyTable.id))

  return ok(rows.map((row) => toView(row.key, row.personName)))
}

async function revokeInWorkspace(
  dependencies: ApiKeyServiceDependencies,
  caller: Caller,
  workspaceSlug: string,
  keyId: string,
): Promise<ApiKeyOutcome<ApiKeyView>> {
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

    const [row] = await tx.select().from(apiKeyTable).where(eq(apiKeyTable.id, keyId)).for('update')

    if (row === undefined || row.accountId === null) {
      return refused('not_found')
    }

    // The key's person must be a member here. Otherwise the owner has no say over the key.
    const [member] = await tx
      .select({ id: workspaceMember.id })
      .from(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, row.accountId)))

    if (member === undefined) {
      return refused('not_found')
    }

    const personName = await personNameOf(tx, row.accountId)

    if (!row.enabled) {
      return ok(toView(row, personName))
    }

    const [revoked] = await tx
      .update(apiKeyTable)
      .set({ enabled: false, updatedAt: dependencies.now() })
      .where(eq(apiKeyTable.id, keyId))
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

    return ok(toView(revoked, personName))
  })
}

/**
 * Records the first request a key authenticates. The update only matches a key
 * whose `first_used_at` is still null, so of several concurrent first requests
 * one writes the entry, and the rest find nothing to change.
 */
async function recordFirstUse(dependencies: ApiKeyServiceDependencies, principal: ApiKeyPrincipal, surface: AuditSurface): Promise<void> {
  await dependencies.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(apiKeyTable)
      .set({ firstUsedAt: dependencies.now() })
      .where(and(eq(apiKeyTable.id, principal.keyId), isNull(apiKeyTable.firstUsedAt)))
      .returning({ id: apiKeyTable.id })

    if (claimed === undefined) {
      return
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'api_key.first_used',
      actor: auditActorOf({ kind: 'api_key', key: principal }),
      surface,
      workspaceId: null,
      targetId: principal.keyId,
      details: {},
    })
  })
}

/**
 * True while the key's person may still sign in: invited, not revoked, and in
 * an allowed domain. The same rule as a session's re-check (`assessSession`),
 * so `lumen revoke` or a domain dropped from AUTH_ALLOWED_DOMAINS stops the
 * person's keys at their next request. The key itself stays enabled, so
 * `lumen reinstate` brings it back.
 */
async function personMayStillSignIn(dependencies: ApiKeyServiceDependencies, accountId: string): Promise<boolean> {
  const [person] = await dependencies.db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.id, accountId)).limit(1)

  if (person === undefined) {
    return false
  }

  return (await assessSession(person, dependencies.access)).kind === 'allowed'
}

async function authenticate(dependencies: ApiKeyServiceDependencies, secret: string, surface: AuditSurface): Promise<ApiKeyAuthentication> {
  const check = await dependencies.auth.verifyApiKey(secret)

  if (check.kind === 'refused') {
    return { kind: 'refused' }
  }

  // The plugin checks the secret. Lumen checks the row too, so a key disabled
  // a moment ago is refused without waiting on the plugin's answer.
  const [row] = await dependencies.db
    .select()
    .from(apiKeyTable)
    .where(and(eq(apiKeyTable.id, check.keyId), eq(apiKeyTable.accountId, check.accountId), eq(apiKeyTable.enabled, true)))

  // A row with no role or person is one that predates per-person keys (migration 0019)
  // or one whose creating transaction has not committed. Neither reaches anything.
  if (row === undefined || row.role === null || row.accountId === null) {
    return { kind: 'refused' }
  }

  if (!(await personMayStillSignIn(dependencies, row.accountId))) {
    return { kind: 'refused' }
  }

  const principal: ApiKeyPrincipal = { keyId: row.id, accountId: row.accountId, role: apiKeyRoleSchema.parse(row.role) }

  if (row.firstUsedAt === null) {
    await recordFirstUse(dependencies, principal, surface)
  }

  return { kind: 'valid', key: principal }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createApiKeyService(dependencies: ApiKeyServiceDependencies): ApiKeyService {
  return {
    listMine: (caller) => listMine(dependencies, caller),
    createMine: (caller, input) => createMine(dependencies, caller, input),
    revokeMine: (caller, keyId) => revokeMine(dependencies, caller, keyId),
    listForWorkspace: (caller, workspaceSlug) => listForWorkspace(dependencies, caller, workspaceSlug),
    revokeInWorkspace: (caller, workspaceSlug, keyId) => revokeInWorkspace(dependencies, caller, workspaceSlug, keyId),
    authenticate: (secret, surface) => authenticate(dependencies, secret, surface),
  }
}
