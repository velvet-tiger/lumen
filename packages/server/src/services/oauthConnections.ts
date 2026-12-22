import { randomUUID } from 'node:crypto'

import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'

import type { Caller, OAuthGrantPrincipal } from '../actor.ts'
import { auditActorOf } from '../actor.ts'
import type { AuditEntry, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type { CallerCredentials, OAuthAuthority, OAuthConsentOutcome, OAuthConsentRequest } from '../auth/createAuth.ts'
import { OAUTH_ACCESS_TOKEN_PREFIX, oauthTokenHash, redirectDisplayOf } from '../auth/oauthProviderPlugin.ts'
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
  verification,
} from '../db/schema/index.ts'
import type { OAuthAccessLevel } from '../db/schema/index.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import { loadWorkspaceScope } from '../db/workspaceScope.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { assessSession } from './session.ts'
import type { SessionAccessRules } from './session.ts'

/**
 * A person's connected apps: MCP clients they approved with OAuth (VEL-550,
 * ADR-0019).
 *
 * The OAuth provider plugin issues the tokens. Lumen keeps the approvals:
 * each approval is its own connection, with the access level, the workspaces
 * ticked, and the hash of the authorisation code it issued. The plugin copies
 * that hash onto every token descended from the code, so each token acts
 * through exactly one connection, and revoking a connection stops its tokens
 * at their next request while the person's other connections carry on.
 *
 * Only the person sees and revokes their own connections. Approving a client
 * again makes another connection; it does not replace the first. The order
 * of an approval: the plugin issues the code (and stores its consent and the
 * code, outside Lumen's transactions); Lumen checks the code and records the
 * connection, its workspaces and the audit entry in one transaction, and
 * deletes the plugin's consent; only then does the browser get the code. A
 * failure before the commit leaves nothing a client can use.
 */

/**
 * Why a consent or connection change was refused. The consent ones each get
 * their own message on `/connect`:
 *
 * - `request_expired`: the signed query is past its time, or was changed.
 * - `no_lumen_access`: the client asked for no `lumen:` scope.
 * - `wrong_resource`: the client did not ask for exactly `<public URL>/mcp`,
 *   so its token would not work there.
 * - `unsupported_prompt`: it asked for a fresh sign-in (`prompt=login`,
 *   `prompt=create`, `max_age`), which this page cannot give.
 * - `consent_refused`: the plugin would not finish the consent.
 */
export type OAuthConnectionRefusal =
  | 'not_found'
  | 'forbidden'
  | 'invalid_input'
  | 'invalid_request'
  | 'request_expired'
  | 'no_lumen_access'
  | 'wrong_resource'
  | 'unsupported_prompt'
  | 'consent_refused'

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
  /**
   * The person's live connections to this same client, newest first, so the
   * page can say that approving adds a connection and changes none of these
   * (owner decision, 2026-12-01). Never anyone else's.
   */
  readonly existingConnections: readonly OAuthConnectionView[]
}

export interface OAuthConnectionView {
  readonly id: string
  readonly client: OAuthClientView
  readonly access: OAuthAccessLevel
  /** The ticked workspaces the person is still a member of. */
  readonly workspaces: readonly { readonly id: string; readonly slug: string; readonly name: string }[]
  readonly createdAt: Date
  readonly lastUsedAt: Date | null
  /**
   * `live` while the connection has an unexpired, unrevoked access or refresh
   * token, or an unexchanged code; `ended` once it has none, such as after
   * the plugin ended its refresh tokens or they expired. An ended connection
   * reaches nothing, and revoking it removes it from the list. Live is a
   * hint: `/mcp` may still refuse every token of a live connection, such as
   * one without `offline_access` whose browser session ended, one for the
   * wrong resource, one bound to a key (`cnf`), or one of a disabled client.
   */
  readonly status: 'live' | 'ended'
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
  /** For a cleanup that failed after an approval failed. Ids only. */
  readonly logger: Logger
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

/**
 * The host a person can check. For a CIMD client, its client id's host,
 * proved by domain ownership, and the redirect's too when that differs. For
 * any other client, the host of the redirect URI this request uses, which is
 * where the code goes. A non-https redirect keeps its scheme, so
 * `x-claude://claude.ai` does not read as the web host `claude.ai`. Pure.
 */
export function clientHostOf(clientId: string, redirectUri: string): string | null {
  const fromId = URL.parse(clientId)
  const redirect = redirectDisplayOf(redirectUri)

  if (fromId === null || fromId.protocol !== 'https:') {
    return redirect
  }

  return redirect === null || redirect === fromId.host ? fromId.host : `${fromId.host} (returns to ${redirect})`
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

/** Prompts that ask for a fresh sign-in or a new account. `/connect` cannot give either, so the plugin would loop. */
const UNSUPPORTED_PROMPTS = new Set(['login', 'create', 'select_account'])

/** The signed request and its client, or why it cannot be read. Checks only what a denial needs too. */
async function readSignedRequest(
  dependencies: OAuthConnectionServiceDependencies,
  oauthQuery: string,
): Promise<{ readonly kind: 'read'; readonly request: OAuthConsentRequest; readonly client: ClientRow } | OAuthConnectionRefused> {
  const request = await dependencies.oauth.readConsentRequest(oauthQuery)

  if (request === null) {
    return refused('request_expired')
  }

  const client = await findClient(dependencies.db, request.clientId)

  return client === null ? refused('not_found') : { kind: 'read', request, client }
}

/**
 * The signed request, its client, and the access it asked for, or why it
 * cannot be approved. Everything is checked before anything is written, so a
 * request whose token could never work on `/mcp` is never approved.
 */
async function readRequest(
  dependencies: OAuthConnectionServiceDependencies,
  oauthQuery: string,
): Promise<{ readonly kind: 'read'; readonly request: OAuthConsentRequest; readonly client: ClientRow; readonly requested: OAuthAccessLevel } | OAuthConnectionRefused> {
  const read = await readSignedRequest(dependencies, oauthQuery)

  if (read.kind === 'refused') {
    return read
  }

  const { request } = read
  const requested = requestedAccessOf(request.scopes)

  if (requested === null) {
    return refused('no_lumen_access')
  }

  if (request.resources.length !== 1 || request.resources[0] !== dependencies.mcpResource) {
    return refused('wrong_resource')
  }

  if (request.hasMaxAge || request.prompts.some((prompt) => UNSUPPORTED_PROMPTS.has(prompt))) {
    return refused('unsupported_prompt')
  }

  return { kind: 'read', request, client: read.client, requested }
}

/** True when the plugin's answer sends the browser to this request's redirect URI with a code. Pure. */
export function isCodeRedirect(url: string, redirectUri: string): boolean {
  const answer = URL.parse(url)
  const expected = URL.parse(redirectUri)

  // Scheme, host, port and path, each compared: `origin` is "null" for a
  // private-use scheme, so it would match any host.
  return (
    answer !== null &&
    expected !== null &&
    answer.protocol === expected.protocol &&
    answer.hostname === expected.hostname &&
    answer.port === expected.port &&
    answer.pathname === expected.pathname &&
    answer.searchParams.has('code') &&
    !answer.searchParams.has('error')
  )
}

/** True for the foreign key failing because the client was deleted, by the purge job, while it was being approved. */
function isClientGone(error: unknown): boolean {
  const database = findPostgresError(error)

  return database !== null && database.code === '23503' && database.constraint_name === 'oauth_connection_client_id_oauth_client_client_id_fk'
}

/**
 * Deletes the plugin's stored consent after an approval failed (see
 * `forgetPluginConsent`). If that fails too, both errors are logged, with
 * ids only, and the caller still sees the first: it is the one that explains
 * what went wrong. Deliberately wide: whatever the cleanup throws, the
 * approval's own error must not be lost.
 */
async function forgetConsentAfterFailure(dependencies: OAuthConnectionServiceDependencies, accountId: string, clientId: string, failure: unknown): Promise<void> {
  try {
    await forgetPluginConsent(dependencies.db, accountId, clientId)
  } catch (cleanup: unknown) {
    dependencies.logger.error('oauth: could not delete the plugin consent after a failed approval; the client may skip /connect once', {
      accountId,
      clientId,
      failure: safeErrorMessage(failure),
      cleanup: safeErrorMessage(cleanup),
    })
  }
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
  const mine = await listMine(dependencies, caller)

  if (mine.kind === 'refused') {
    return mine
  }

  // Live only: an ended connection reaches nothing, so it is not one the approval sits beside.
  const existingConnections = mine.value.filter((connection) => connection.client.clientId === read.client.clientId && connection.status === 'live')

  return ok({
    client: toClientView(read.client, clientHostOf(read.client.clientId, read.request.redirectUri)),
    requestedAccess: read.requested,
    workspaces: scope.workspaces.map(({ id, slug, name, role }) => ({ id, slug, name, role })),
    existingConnections,
  })
}

/**
 * Deletes the plugin's stored consent for one person and client, so its
 * authorize endpoint sends the browser to /connect again. Lumen never keeps
 * it: an approval is a connection, and the plugin's consent would let the
 * client skip the page that shows the host (ADR-0019).
 */
async function forgetPluginConsent(db: DatabaseExecutor, accountId: string, clientId: string): Promise<void> {
  await db.delete(oauthConsent).where(and(eq(oauthConsent.userId, accountId), eq(oauthConsent.clientId, clientId)))
}

/**
 * Deletes the access and refresh tokens descended from one connection's
 * authorisation code, refreshed ones included, and the plugin's stored
 * consent. Other connections of the same person and client keep theirs.
 */
async function deleteConnectionTokens(tx: DatabaseExecutor, connection: { readonly accountId: string; readonly clientId: string; readonly authorizationCodeId: string | null }): Promise<void> {
  if (connection.authorizationCodeId !== null) {
    // The code itself first, if it was never exchanged: the plugin keeps it
    // in `verification`, keyed by the code's hash (Lumen sets no
    // `verification.storeIdentifier`, so the plugin's hash is stored as is).
    // Gone, a held-back code can no longer be swapped for tokens.
    await tx.delete(verification).where(eq(verification.identifier, connection.authorizationCodeId))
    // Access tokens before refresh tokens: one may point at a refresh token.
    await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.authorizationCodeId, connection.authorizationCodeId))
    await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.authorizationCodeId, connection.authorizationCodeId))
  }

  await forgetPluginConsent(tx, connection.accountId, connection.clientId)
}

function revokedEntry(caller: Caller, connectionId: string, clientId: string): AuditEntry {
  return {
    action: 'oauth_grant.revoked',
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: null,
    targetId: connectionId,
    details: { clientId, reason: 'revoked' },
  }
}

/** Thrown inside an approval's transaction when its code is not one the plugin issued for this person and client. Rolls it back. */
class CodeNotIssuedError extends Error {
  override readonly name = 'CodeNotIssuedError'
}

/** The parts of the plugin's stored authorisation code Lumen checks (1.7.28, `redirectWithAuthorizationCode`). */
const storedCodeSchema = z.object({ type: z.literal('authorization_code'), userId: z.string(), query: z.object({ client_id: z.string() }) })

/**
 * True when the plugin stored an unexpired code with this hash, issued to
 * this person for this client. A defence in depth: the code comes from the
 * plugin's own answer, but nothing is recorded for a code that does not
 * check out. Reads only.
 */
export async function codeWasIssued(
  db: DatabaseExecutor,
  code: { readonly authorizationCodeId: string; readonly accountId: string; readonly clientId: string; readonly now: Date },
): Promise<boolean> {
  const [row] = await db
    .select({ value: verification.value, expiresAt: verification.expiresAt })
    .from(verification)
    .where(eq(verification.identifier, code.authorizationCodeId))

  if (row === undefined || row.expiresAt <= code.now) {
    return false
  }

  let value: unknown

  try {
    value = JSON.parse(row.value)
  } catch (error: unknown) {
    // A row that is not JSON is not a code the plugin issued.
    if (error instanceof SyntaxError) {
      return false
    }

    throw error
  }

  const parsed = storedCodeSchema.safeParse(value)

  return parsed.success && parsed.data.userId === code.accountId && parsed.data.query.client_id === code.clientId
}

/**
 * Records one approval as a new connection, bound to the authorisation code
 * the plugin issued for it, in one transaction. Earlier connections to the
 * same client are left as they are (ADR-0019): each approval is its own.
 */
async function recordApproval(
  dependencies: OAuthConnectionServiceDependencies,
  caller: Caller,
  accountId: string,
  clientId: string,
  approval: { readonly workspaceIds: readonly string[]; readonly access: OAuthAccessLevel; readonly clientHost: string | null; readonly authorizationCodeId: string },
): Promise<string> {
  return dependencies.db.transaction(async (tx) => {
    const now = dependencies.now()

    if (!(await codeWasIssued(tx, { authorizationCodeId: approval.authorizationCodeId, accountId, clientId, now }))) {
      throw new CodeNotIssuedError(`The code for client ${clientId} was not issued to account ${accountId}`)
    }

    // The plugin's stored consent, written just now, would let the client skip /connect next time.
    await forgetPluginConsent(tx, accountId, clientId)

    const id = randomUUID()

    await tx.insert(oauthConnection).values({
      id,
      accountId,
      clientId,
      access: approval.access,
      clientHost: approval.clientHost,
      authorizationCodeId: approval.authorizationCodeId,
      createdAt: now,
    })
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

  // The plugin issues the code first. Until the approval below commits, the
  // code is held here and never reaches the browser, so a refusal, or a
  // failure of the transaction, changes nothing a client can use. The
  // plugin's stored consent is deleted in that transaction, so every later
  // authorisation comes back through /connect.
  const { accountId } = person
  const { clientId } = read.client
  let finished: OAuthConsentOutcome

  try {
    finished = await dependencies.oauth.completeConsent(credentials, {
      oauthQuery: parsed.data.oauthQuery,
      accept: true,
      scope: acceptedScopeFor(read.request.scopes, parsed.data.access),
    })
  } catch (error: unknown) {
    // The plugin stores its consent before it issues the code, so a failure
    // after that leaves the consent behind. Wide on purpose: any failure.
    await forgetConsentAfterFailure(dependencies, accountId, clientId, error)
    throw error
  }

  const redirectUrl = finished.kind === 'redirect' && isCodeRedirect(finished.url, read.request.redirectUri) ? finished.url : null
  const code = redirectUrl === null ? null : new URL(redirectUrl).searchParams.get('code')

  if (redirectUrl === null || code === null) {
    await forgetPluginConsent(dependencies.db, accountId, clientId)
    return refused('consent_refused')
  }

  // The host the consent page showed for this same signed request.
  const clientHost = clientHostOf(clientId, read.request.redirectUri)

  try {
    // The plugin stores the code's hash as `authorizationCodeId`, and copies
    // it onto every token descended from the code (1.7.28,
    // `createOpaqueAccessToken`, `createRefreshToken`, the refresh grant).
    await recordApproval(dependencies, caller, accountId, clientId, { ...parsed.data, clientHost, authorizationCodeId: oauthTokenHash(code) })
  } catch (error: unknown) {
    // The plugin stored its consent outside the transaction that failed.
    // Left there, it would let the client skip /connect next time.
    await forgetConsentAfterFailure(dependencies, accountId, clientId, error)

    if (isClientGone(error)) {
      return refused('not_found')
    }

    if (error instanceof CodeNotIssuedError) {
      return refused('consent_refused')
    }

    throw error
  }

  return ok({ redirectUrl })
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

  // A denial needs only a signed request: any request may be turned down.
  const read = await readSignedRequest(dependencies, parsed.data.oauthQuery)

  if (read.kind === 'refused') {
    return read
  }

  const finished = await dependencies.oauth.completeConsent(credentials, { oauthQuery: parsed.data.oauthQuery, accept: false, scope: null })

  return finished.kind === 'redirect' ? ok({ redirectUrl: finished.url }) : refused('consent_refused')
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
      authorizationCodeId: oauthConnection.authorizationCodeId,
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

  const usable = await usableCodes(
    dependencies.db,
    rows.flatMap((row) => (row.authorizationCodeId === null ? [] : [row.authorizationCodeId])),
    dependencies.now(),
  )

  // Names come from the person's own scope, so a workspace they have left is not named.
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor)
  const workspaces = new Map(scope.workspaces.map((candidate) => [candidate.id, { id: candidate.id, slug: candidate.slug, name: candidate.name }]))

  const views: OAuthConnectionView[] = rows.map((row) => ({
    id: row.id,
    client: toClientView(row.client, row.clientHost),
    access: accessLevelSchema.parse(row.access),
    workspaces: ticked.flatMap((entry) => {
      const named = entry.connectionId === row.id ? workspaces.get(entry.workspaceId) : undefined

      return named === undefined ? [] : [named]
    }),
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    status: row.authorizationCodeId !== null && usable.has(row.authorizationCodeId) ? 'live' : 'ended',
  }))

  // Live first, each group newest first (the query's order, which sort keeps).
  return ok([...views].sort((a, b) => (a.status === b.status ? 0 : a.status === 'live' ? -1 : 1)))
}

/**
 * Of these authorisation code hashes, the ones something can still be done
 * with: an unexpired, unrevoked access or refresh token descended from the
 * code, or the code itself not yet exchanged and not expired. Reads only.
 */
async function usableCodes(db: DatabaseExecutor, codeIds: readonly string[], now: Date): Promise<ReadonlySet<string>> {
  if (codeIds.length === 0) {
    return new Set()
  }

  const [access, refresh, codes] = await Promise.all([
    db
      .selectDistinct({ id: oauthAccessToken.authorizationCodeId })
      .from(oauthAccessToken)
      .where(and(inArray(oauthAccessToken.authorizationCodeId, [...codeIds]), isNull(oauthAccessToken.revoked), gt(oauthAccessToken.expiresAt, now))),
    db
      .selectDistinct({ id: oauthRefreshToken.authorizationCodeId })
      .from(oauthRefreshToken)
      .where(and(inArray(oauthRefreshToken.authorizationCodeId, [...codeIds]), isNull(oauthRefreshToken.revoked), gt(oauthRefreshToken.expiresAt, now))),
    db
      .selectDistinct({ id: verification.identifier })
      .from(verification)
      .where(and(inArray(verification.identifier, [...codeIds]), gt(verification.expiresAt, now))),
  ])

  return new Set([...access, ...refresh, ...codes].flatMap((row) => (row.id === null ? [] : [row.id])))
}

async function revokeMine(dependencies: OAuthConnectionServiceDependencies, caller: Caller, connectionId: string): Promise<OAuthConnectionOutcome<null>> {
  const person = personOf(caller)

  if (person === null) {
    return refused('forbidden')
  }

  return dependencies.db.transaction(async (tx): Promise<OAuthConnectionOutcome<null>> => {
    // Only the person's own connection: anyone else's id answers not found.
    const [row] = await tx
      .select({ id: oauthConnection.id, clientId: oauthConnection.clientId, revokedAt: oauthConnection.revokedAt, authorizationCodeId: oauthConnection.authorizationCodeId })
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
    // Only this connection's tokens: the person's other connections to the client keep working.
    await deleteConnectionTokens(tx, { accountId: person.accountId, clientId: row.clientId, authorizationCodeId: row.authorizationCodeId })
    await recordAuditEntry(drizzleAuditWriter(tx), revokedEntry(caller, row.id, row.clientId))

    return ok(null)
  })
}

/** The token's row, if it is live and issued for the MCP resource. Reads only. */
async function findLiveToken(
  dependencies: OAuthConnectionServiceDependencies,
  token: string,
): Promise<{ readonly userId: string; readonly clientId: string; readonly scopes: readonly string[]; readonly authorizationCodeId: string } | null> {
  const [row] = await dependencies.db
    .select({
      userId: oauthAccessToken.userId,
      authorizationCodeId: oauthAccessToken.authorizationCodeId,
      clientId: oauthAccessToken.clientId,
      scopes: oauthAccessToken.scopes,
      resources: oauthAccessToken.resources,
      expiresAt: oauthAccessToken.expiresAt,
      revoked: oauthAccessToken.revoked,
      sessionId: oauthAccessToken.sessionId,
      confirmation: oauthAccessToken.confirmation,
      clientDisabled: oauthClient.disabled,
    })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .where(eq(oauthAccessToken.token, oauthTokenHash(token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))))

  const now = dependencies.now()

  if (
    row === undefined ||
    row.userId === null ||
    // Every token Lumen accepts descends from a code an approval recorded.
    row.authorizationCodeId === null ||
    row.revoked !== null ||
    row.expiresAt === null ||
    row.expiresAt <= now ||
    row.clientDisabled === true ||
    // A token bound to a key (DPoP, `cnf`) needs a proof `/mcp` does not check, so it is refused rather than used as a plain bearer token.
    row.confirmation !== null ||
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

  return { userId: row.userId, clientId: row.clientId, scopes: row.scopes, authorizationCodeId: row.authorizationCodeId }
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
    .where(
      and(
        // The one connection whose approval issued the token's code. Its
        // person and client must match too, as a second check.
        eq(oauthConnection.authorizationCodeId, found.authorizationCodeId),
        eq(oauthConnection.accountId, found.userId),
        eq(oauthConnection.clientId, found.clientId),
        isNull(oauthConnection.revokedAt),
      ),
    )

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
