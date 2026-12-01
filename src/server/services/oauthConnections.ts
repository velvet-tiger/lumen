import { randomUUID } from 'node:crypto'

import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'

import type { Caller, OAuthGrantPrincipal } from '../actor.ts'
import { auditActorOf } from '../actor.ts'
import type { AuditEntry, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type { CallerCredentials, OAuthAuthority, OAuthConsentRequest } from '../auth/createAuth.ts'
import { OAUTH_ACCESS_TOKEN_PREFIX, oauthTokenHash } from '../auth/oauthProviderPlugin.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import {
  OAUTH_ACCESS_LEVELS,
  oauthAccessToken,
  oauthClient,
  oauthConnection,
  oauthConnectionWorkspace,
  oauthConsent,
  oauthRefreshToken,
  session,
  user,
} from '../db/schema/index.ts'
import type { OAuthAccessLevel } from '../db/schema/index.ts'
import { loadWorkspaceScope } from '../db/workspaceScope.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { assessSession } from './session.ts'
import type { SessionAccessRules } from './session.ts'

/**
 * A person's connected apps: MCP clients they approved with OAuth (LIT-44,
 * ADR-0019).
 *
 * The OAuth provider plugin issues the tokens. Lumen keeps the approval: one
 * connection per person and client, with the access level and the workspaces
 * ticked. A token acts only through its person's live connection to its
 * client, so revoking the connection stops every token at its next request.
 *
 * Only the person sees and revokes their own connections. Approving a client
 * again replaces the live connection, so a narrower choice takes effect at
 * once. Every approval and revocation commits with its audit entry. The
 * plugin's own consent and authorisation code are written after the approval
 * commits, by the plugin, outside the transaction: a failure there leaves a
 * connection no token uses yet, which the next approval replaces.
 */

export type OAuthConnectionRefusal = 'not_found' | 'forbidden' | 'invalid_input' | 'invalid_request'

export interface OAuthConnectionRefused {
  readonly kind: 'refused'
  readonly refusal: OAuthConnectionRefusal
  readonly issues: readonly RecordIssue[]
}

export type OAuthConnectionOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | OAuthConnectionRefused

/** A client as the consent page and the connected apps page show it. The host is what a person can check; a name is not proof. */
export interface OAuthClientView {
  readonly clientId: string
  readonly name: string | null
  /**
   * The host the client is identified by: its client id URL's for a CIMD
   * client (proved by domain ownership), or else the host of the redirect URI
   * the request uses, which is where the code goes. Never another registered
   * redirect URI's: a client may register a harmless-looking one first.
   */
  readonly host: string | null
  readonly logoUri: string | null
}

export interface ConsentWorkspaceView {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly role: WorkspaceRole
}

export interface ConsentView {
  readonly client: OAuthClientView
  /** The most the client asked for: `write` when it asked for `lumen:write`. */
  readonly requestedAccess: OAuthAccessLevel
  /** The person's workspaces, with their role in each. */
  readonly workspaces: readonly ConsentWorkspaceView[]
}

export interface OAuthConnectionView {
  readonly id: string
  readonly client: OAuthClientView
  readonly access: OAuthAccessLevel
  /** The ticked workspaces the person is still a member of. */
  readonly workspaces: readonly { readonly id: string; readonly slug: string; readonly name: string }[]
  readonly createdAt: Date
  readonly lastUsedAt: Date | null
}

/** Where to send the browser next: back to the client. */
export interface ConsentRedirect {
  readonly redirectUrl: string
}

/** What a bearer token on `/mcp` proves: a live grant, or nothing. */
export type OAuthTokenAuthentication = { readonly kind: 'valid'; readonly grant: OAuthGrantPrincipal } | { readonly kind: 'refused' }

export interface OAuthConnectionService {
  /** What the consent page shows for a signed authorisation request. A person only. */
  readonly describeConsent: (caller: Caller, oauthQuery: unknown) => Promise<OAuthConnectionOutcome<ConsentView>>
  /** Records the person's approval, then finishes the plugin's consent. A person only. */
  readonly approve: (caller: Caller, credentials: CallerCredentials, input: unknown) => Promise<OAuthConnectionOutcome<ConsentRedirect>>
  /** Tells the client the person said no. Records nothing. A person only. */
  readonly deny: (caller: Caller, credentials: CallerCredentials, input: unknown) => Promise<OAuthConnectionOutcome<ConsentRedirect>>
  /** The caller's live connections, newest first. A person only. */
  readonly listMine: (caller: Caller) => Promise<OAuthConnectionOutcome<readonly OAuthConnectionView[]>>
  /** Revokes one of the caller's connections and ends its tokens. Revoking a revoked one changes nothing. A person only. */
  readonly revokeMine: (caller: Caller, connectionId: string) => Promise<OAuthConnectionOutcome<null>>
  /**
   * Checks an access token on `/mcp`. Null: not an OAuth access token at all,
   * so another verifier may try it. Refuses a token that is unknown, expired,
   * revoked, for another resource, or whose connection or person's access is
   * gone. Records the connection's use.
   */
  readonly authenticate: (token: string, surface: AuditSurface) => Promise<OAuthTokenAuthentication | null>
}

export interface OAuthConnectionServiceDependencies {
  readonly db: Database
  readonly oauth: Pick<OAuthAuthority, 'readConsentRequest' | 'completeConsent'>
  /** The one resource tokens may be issued for: `<public URL>/mcp`. */
  readonly mcpResource: string
  /** The same re-check a session cookie gets, applied to the token's person on every request. */
  readonly access: SessionAccessRules
  readonly now: () => Date
}

const MAX_WORKSPACES = 100

const oauthQuerySchema = z.string().min(1).max(8_192)

const approveInputSchema = z
  .object({
    oauthQuery: oauthQuerySchema,
    workspaceIds: z
      .array(z.string().min(1).max(200))
      .min(1, 'Choose at least one workspace')
      .max(MAX_WORKSPACES)
      .refine((ids) => new Set(ids).size === ids.length, 'A workspace is listed twice'),
    access: z.enum(OAUTH_ACCESS_LEVELS),
  })
  .strict()

const denyInputSchema = z.object({ oauthQuery: oauthQuerySchema }).strict()

const accessLevelSchema = z.enum(OAUTH_ACCESS_LEVELS)

function refused(refusal: OAuthConnectionRefusal, issues: readonly RecordIssue[] = []): OAuthConnectionRefused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** The caller as a signed-in person. A key or a client manages no connections. */
function personOf(caller: Caller): { readonly accountId: string; readonly email: string; readonly name: string } | null {
  return caller.actor.kind === 'account' ? { accountId: caller.actor.account.id, email: caller.actor.account.email, name: caller.actor.account.name } : null
}

/** The access a client asked for, from its scopes. Null when it asked for neither. Pure. */
export function requestedAccessOf(scopes: readonly string[]): OAuthAccessLevel | null {
  if (scopes.includes('lumen:write')) {
    return 'write'
  }

  return scopes.includes('lumen:read') ? 'read' : null
}

/**
 * The scopes to accept for the person's choice: what the client asked for,
 * less `lumen:write` when the person chose read. Null when nothing would be
 * left, which the plugin reads as "accept what was asked"; the connection
 * then still caps the client at read. Pure.
 */
export function acceptedScopeFor(requested: readonly string[], access: OAuthAccessLevel): string | null {
  const accepted = requested.filter((scope) => scope !== 'lumen:write' || access === 'write')

  return accepted.length === 0 ? null : accepted.join(' ')
}

/** The host a person can check: the client id's, when it is a URL (CIMD), or else the redirect URI's the request uses. Pure. */
export function clientHostOf(clientId: string, redirectUri: string): string | null {
  const fromId = URL.parse(clientId)

  if (fromId !== null && fromId.protocol === 'https:') {
    return fromId.host
  }

  const fromRedirect = URL.parse(redirectUri)

  if (fromRedirect === null) {
    return null
  }

  return fromRedirect.host === '' ? fromRedirect.protocol.replace(/:$/u, '') : fromRedirect.host
}

type ClientRow = Pick<typeof oauthClient.$inferSelect, 'clientId' | 'name' | 'icon' | 'disabled'>

function toClientView(row: ClientRow, host: string | null): OAuthClientView {
  const name = row.name?.trim() ?? ''
  const logo = row.icon === null ? null : URL.parse(row.icon)

  return {
    clientId: row.clientId,
    name: name === '' ? null : name,
    host,
    // Only an https logo is shown; anything else could be a tracking or script URL.
    logoUri: logo !== null && logo.protocol === 'https:' ? logo.toString() : null,
  }
}

async function findClient(db: DatabaseExecutor, clientId: string): Promise<ClientRow | null> {
  const [row] = await db
    .select({ clientId: oauthClient.clientId, name: oauthClient.name, icon: oauthClient.icon, disabled: oauthClient.disabled })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))

  return row === undefined || row.disabled === true ? null : row
}

/** The signed request, its client, and the access it asked for, or why the consent cannot go on. */
async function readRequest(
  dependencies: OAuthConnectionServiceDependencies,
  oauthQuery: string,
): Promise<{ readonly kind: 'read'; readonly request: OAuthConsentRequest; readonly client: ClientRow; readonly requested: OAuthAccessLevel } | OAuthConnectionRefused> {
  const request = await dependencies.oauth.readConsentRequest(oauthQuery)

  if (request === null) {
    return refused('invalid_request', [{ path: 'oauthQuery', message: 'This request has expired or was changed. Start connecting again from the app.' }])
  }

  const client = await findClient(dependencies.db, request.clientId)

  if (client === null) {
    return refused('not_found')
  }

  const requested = requestedAccessOf(request.scopes)

  if (requested === null) {
    return refused('invalid_request', [{ path: 'oauthQuery', message: 'The app did not ask for access to Lumen.' }])
  }

  return { kind: 'read', request, client, requested }
}

async function describeConsent(dependencies: OAuthConnectionServiceDependencies, caller: Caller, oauthQuery: unknown): Promise<OAuthConnectionOutcome<ConsentView>> {
  if (personOf(caller) === null) {
    return refused('forbidden')
  }

  const query = oauthQuerySchema.safeParse(oauthQuery)

  if (!query.success) {
    return refused('invalid_input', toRecordIssues(query.error, 'oauthQuery'))
  }

  const read = await readRequest(dependencies, query.data)

  if (read.kind === 'refused') {
    return read
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)

  return ok({
    client: toClientView(read.client, clientHostOf(read.client.clientId, read.request.redirectUri)),
    requestedAccess: read.requested,
    workspaces: scope.workspaces.map(({ id, slug, name, role }) => ({ id, slug, name, role })),
  })
}

/**
 * Ends a person's live connection to a client, in `tx`: marks it revoked and
 * deletes the plugin's tokens and stored consent for that person and client,
 * so the client must ask again. Gives back the revoked connection's id, or
 * null when there was none.
 */
async function endLiveConnection(tx: DatabaseExecutor, accountId: string, clientId: string, now: Date): Promise<string | null> {
  const [live] = await tx
    .update(oauthConnection)
    .set({ revokedAt: now })
    .where(and(eq(oauthConnection.accountId, accountId), eq(oauthConnection.clientId, clientId), isNull(oauthConnection.revokedAt)))
    .returning({ id: oauthConnection.id })

  await deletePluginGrants(tx, accountId, clientId)

  return live?.id ?? null
}

/** Deletes every access token, refresh token and stored consent the plugin holds for one person and client. */
async function deletePluginGrants(tx: DatabaseExecutor, accountId: string, clientId: string): Promise<void> {
  // Access tokens first: one may point at a refresh token.
  await tx.delete(oauthAccessToken).where(and(eq(oauthAccessToken.userId, accountId), eq(oauthAccessToken.clientId, clientId)))
  await tx.delete(oauthRefreshToken).where(and(eq(oauthRefreshToken.userId, accountId), eq(oauthRefreshToken.clientId, clientId)))
  await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, accountId), eq(oauthConsent.clientId, clientId)))
}

function revokedEntry(caller: Caller, connectionId: string, clientId: string, reason: 'revoked' | 'replaced'): AuditEntry {
  return {
    action: 'oauth_grant.revoked',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: null,
    targetId: connectionId,
    details: { clientId, reason },
  }
}

/** Replaces any live connection to the client with a new one, and records both, in one transaction. */
async function recordApproval(
  dependencies: OAuthConnectionServiceDependencies,
  caller: Caller,
  accountId: string,
  clientId: string,
  approval: { readonly workspaceIds: readonly string[]; readonly access: OAuthAccessLevel; readonly clientHost: string | null },
): Promise<string> {
  return dependencies.db.transaction(async (tx) => {
    const now = dependencies.now()
    const replaced = await endLiveConnection(tx, accountId, clientId, now)

    if (replaced !== null) {
      await recordAuditEntry(drizzleAuditWriter(tx), revokedEntry(caller, replaced, clientId, 'replaced'))
    }

    const id = randomUUID()

    await tx.insert(oauthConnection).values({ id, accountId, clientId, access: approval.access, clientHost: approval.clientHost, createdAt: now })
    await tx.insert(oauthConnectionWorkspace).values(approval.workspaceIds.map((workspaceId) => ({ connectionId: id, workspaceId })))
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'oauth_grant.approved',
      actor: auditActorOf(caller.actor),
      surface: caller.surface,
      workspaceId: null,
      targetId: id,
      details: { clientId, workspaceIds: [...approval.workspaceIds].sort().join(','), access: approval.access },
    })

    return id
  })
}

async function approve(
  dependencies: OAuthConnectionServiceDependencies,
  caller: Caller,
  credentials: CallerCredentials,
  input: unknown,
): Promise<OAuthConnectionOutcome<ConsentRedirect>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  const parsed = approveInputSchema.safeParse(input)

  if (!parsed.success) {
    return refused('invalid_input', toRecordIssues(parsed.error, null))
  }

  const read = await readRequest(dependencies, parsed.data.oauthQuery)

  if (read.kind === 'refused') {
    return read
  }

  if (parsed.data.access === 'write' && read.requested !== 'write') {
    return refused('invalid_input', [{ path: 'access', message: 'The app asked to read only.' }])
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)
  const reachable = new Set(scope.workspaces.map((candidate) => candidate.id))
  const strangers = parsed.data.workspaceIds.filter((id) => !reachable.has(id))

  if (strangers.length > 0) {
    return refused('invalid_input', [{ path: 'workspaceIds', message: 'Choose only workspaces you are a member of.' }])
  }

  // The host the consent page showed for this same signed request.
  const clientHost = clientHostOf(read.client.clientId, read.request.redirectUri)

  await recordApproval(dependencies, caller, person.accountId, read.client.clientId, { ...parsed.data, clientHost })

  const finished = await dependencies.oauth.completeConsent(credentials, {
    oauthQuery: parsed.data.oauthQuery,
    accept: true,
    scope: acceptedScopeFor(read.request.scopes, parsed.data.access),
  })

  return finished.kind === 'redirect' ? ok({ redirectUrl: finished.url }) : refused('invalid_request', [{ path: 'oauthQuery', message: finished.error }])
}

async function deny(
  dependencies: OAuthConnectionServiceDependencies,
  caller: Caller,
  credentials: CallerCredentials,
  input: unknown,
): Promise<OAuthConnectionOutcome<ConsentRedirect>> {
  if (personOf(caller) === null) {
    return refused('forbidden')
  }

  const parsed = denyInputSchema.safeParse(input)

  if (!parsed.success) {
    return refused('invalid_input', toRecordIssues(parsed.error, null))
  }

  const read = await readRequest(dependencies, parsed.data.oauthQuery)

  if (read.kind === 'refused') {
    return read
  }

  const finished = await dependencies.oauth.completeConsent(credentials, { oauthQuery: parsed.data.oauthQuery, accept: false, scope: null })

  return finished.kind === 'redirect' ? ok({ redirectUrl: finished.url }) : refused('invalid_request', [{ path: 'oauthQuery', message: finished.error }])
}

async function listMine(dependencies: OAuthConnectionServiceDependencies, caller: Caller): Promise<OAuthConnectionOutcome<readonly OAuthConnectionView[]>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  const rows = await dependencies.db
    .select({
      id: oauthConnection.id,
      access: oauthConnection.access,
      createdAt: oauthConnection.createdAt,
      lastUsedAt: oauthConnection.lastUsedAt,
      clientHost: oauthConnection.clientHost,
      client: { clientId: oauthClient.clientId, name: oauthClient.name, icon: oauthClient.icon, disabled: oauthClient.disabled },
    })
    .from(oauthConnection)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConnection.clientId))
    .where(and(eq(oauthConnection.accountId, person.accountId), isNull(oauthConnection.revokedAt)))
    .orderBy(desc(oauthConnection.createdAt), desc(oauthConnection.id))

  const ticked =
    rows.length === 0
      ? []
      : await dependencies.db
          .select({ connectionId: oauthConnectionWorkspace.connectionId, workspaceId: oauthConnectionWorkspace.workspaceId })
          .from(oauthConnectionWorkspace)
          .where(inArray(oauthConnectionWorkspace.connectionId, rows.map((row) => row.id)))

  // Names come from the person's own scope, so a workspace they have left is not named.
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)
  const workspaces = new Map(scope.workspaces.map((candidate) => [candidate.id, { id: candidate.id, slug: candidate.slug, name: candidate.name }]))

  return ok(
    rows.map((row) => ({
      id: row.id,
      client: toClientView(row.client, row.clientHost),
      access: accessLevelSchema.parse(row.access),
      workspaces: ticked.flatMap((entry) => {
        const named = entry.connectionId === row.id ? workspaces.get(entry.workspaceId) : undefined

        return named === undefined ? [] : [named]
      }),
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
    })),
  )
}

async function revokeMine(dependencies: OAuthConnectionServiceDependencies, caller: Caller, connectionId: string): Promise<OAuthConnectionOutcome<null>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  return dependencies.db.transaction(async (tx): Promise<OAuthConnectionOutcome<null>> => {
    // Only the person's own connection: anyone else's id answers not found.
    const [row] = await tx
      .select({ id: oauthConnection.id, clientId: oauthConnection.clientId, revokedAt: oauthConnection.revokedAt })
      .from(oauthConnection)
      .where(and(eq(oauthConnection.id, connectionId), eq(oauthConnection.accountId, person.accountId)))
      .for('update')

    if (row === undefined) {
      return refused('not_found')
    }

    if (row.revokedAt !== null) {
      return ok(null)
    }

    await tx.update(oauthConnection).set({ revokedAt: dependencies.now() }).where(eq(oauthConnection.id, row.id))
    await deletePluginGrants(tx, person.accountId, row.clientId)
    await recordAuditEntry(drizzleAuditWriter(tx), revokedEntry(caller, row.id, row.clientId, 'revoked'))

    return ok(null)
  })
}

/** The token's row, if it is live and issued for the MCP resource. Reads only. */
async function findLiveToken(
  dependencies: OAuthConnectionServiceDependencies,
  token: string,
): Promise<{ readonly userId: string; readonly clientId: string; readonly scopes: readonly string[] } | null> {
  const [row] = await dependencies.db
    .select({
      userId: oauthAccessToken.userId,
      clientId: oauthAccessToken.clientId,
      scopes: oauthAccessToken.scopes,
      resources: oauthAccessToken.resources,
      expiresAt: oauthAccessToken.expiresAt,
      revoked: oauthAccessToken.revoked,
      sessionId: oauthAccessToken.sessionId,
      clientDisabled: oauthClient.disabled,
    })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .where(eq(oauthAccessToken.token, oauthTokenHash(token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))))

  const now = dependencies.now()

  if (
    row === undefined ||
    row.userId === null ||
    row.revoked !== null ||
    row.expiresAt === null ||
    row.expiresAt <= now ||
    row.clientDisabled === true ||
    // The audience check (RFC 8707): a token for anything else is not for /mcp.
    !(row.resources ?? []).includes(dependencies.mcpResource)
  ) {
    return null
  }

  // A token issued with a browser session ends with that session, as the
  // plugin's own check does (1.7.28, `validateOpaqueAccessToken`). A refreshed
  // token has no session.
  if (row.sessionId !== null) {
    const [live] = await dependencies.db.select({ expiresAt: session.expiresAt }).from(session).where(eq(session.id, row.sessionId))

    if (live === undefined || live.expiresAt <= now) {
      return null
    }
  }

  return { userId: row.userId, clientId: row.clientId, scopes: row.scopes }
}

/** True while the person may still sign in: the same rule a session cookie is re-checked against. */
async function personMayStillSignIn(dependencies: OAuthConnectionServiceDependencies, accountId: string): Promise<boolean> {
  const [person] = await dependencies.db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.id, accountId)).limit(1)

  return person !== undefined && (await assessSession(person, dependencies.access)).kind === 'allowed'
}

/**
 * Notes the connection's use. The first use also writes `oauth_grant.first_used`,
 * in the statement that sets `first_used_at`, so concurrent first requests
 * write one entry between them.
 */
async function recordUse(dependencies: OAuthConnectionServiceDependencies, grant: OAuthGrantPrincipal, surface: AuditSurface, firstUse: boolean): Promise<void> {
  const now = dependencies.now()

  if (!firstUse) {
    await dependencies.db.update(oauthConnection).set({ lastUsedAt: now }).where(eq(oauthConnection.id, grant.connectionId))
    return
  }

  await dependencies.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(oauthConnection)
      .set({ firstUsedAt: now, lastUsedAt: now })
      .where(and(eq(oauthConnection.id, grant.connectionId), isNull(oauthConnection.firstUsedAt)))
      .returning({ id: oauthConnection.id })

    if (claimed === undefined) {
      await tx.update(oauthConnection).set({ lastUsedAt: now }).where(eq(oauthConnection.id, grant.connectionId))
      return
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'oauth_grant.first_used',
      actor: auditActorOf({ kind: 'oauth_grant', grant }),
      surface,
      workspaceId: null,
      targetId: grant.connectionId,
      details: { clientId: grant.clientId },
    })
  })
}

async function authenticate(dependencies: OAuthConnectionServiceDependencies, token: string, surface: AuditSurface): Promise<OAuthTokenAuthentication | null> {
  if (!token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) {
    return null
  }

  const found = await findLiveToken(dependencies, token)

  if (found === null || !(await personMayStillSignIn(dependencies, found.userId))) {
    return { kind: 'refused' }
  }

  const [connection] = await dependencies.db
    .select({ id: oauthConnection.id, access: oauthConnection.access, firstUsedAt: oauthConnection.firstUsedAt })
    .from(oauthConnection)
    .where(and(eq(oauthConnection.accountId, found.userId), eq(oauthConnection.clientId, found.clientId), isNull(oauthConnection.revokedAt)))

  if (connection === undefined) {
    return { kind: 'refused' }
  }

  // Write needs both the person's approval and the token's scope.
  const access: OAuthAccessLevel = accessLevelSchema.parse(connection.access) === 'write' && found.scopes.includes('lumen:write') ? 'write' : 'read'
  const grant: OAuthGrantPrincipal = { connectionId: connection.id, accountId: found.userId, clientId: found.clientId, access }

  await recordUse(dependencies, grant, surface, connection.firstUsedAt === null)

  return { kind: 'valid', grant }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createOAuthConnectionService(dependencies: OAuthConnectionServiceDependencies): OAuthConnectionService {
  return {
    describeConsent: (caller, oauthQuery) => describeConsent(dependencies, caller, oauthQuery),
    approve: (caller, credentials, input) => approve(dependencies, caller, credentials, input),
    deny: (caller, credentials, input) => deny(dependencies, caller, credentials, input),
    listMine: (caller) => listMine(dependencies, caller),
    revokeMine: (caller, connectionId) => revokeMine(dependencies, caller, connectionId),
    authenticate: (token, surface) => authenticate(dependencies, token, surface),
  }
}
