import { getCurrentAdapter, getCurrentDBAdapterAsyncLocalStorage, runWithTransaction } from '@better-auth/core/context'
import { DrizzleQueryError, eq } from 'drizzle-orm'
import { z } from 'zod'
import { betterAuth } from 'better-auth'
import type { BetterAuthAdvancedOptions } from 'better-auth'
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, getIP } from 'better-auth/api'
import { getCookies, parseCookies } from 'better-auth/cookies'

import type { AuditEntry } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type { AuthConfig } from '../config.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import {
  account,
  auditEntry,
  session,
  user,
  verification,
  workspace,
  apiKeyTable,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  workspaceInvitation,
  workspaceMember,
} from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { apiKeyPlugin, apiKeyPluginPaths } from './apiKeyPlugin.ts'
import { adapterAuditWriter, AUDIT_MODEL, auditLogPlugin } from './auditLogPlugin.ts'
import { createBetterAuthLogger } from './betterAuthLogger.ts'
import { applyPendingAdminGrant, openBootstrapInvitation } from './bootstrapAdmin.ts'
import type { InvitationLookup } from './invitations.ts'
import { oauthClosedPaths, oauthProviderPlugins } from './oauthProviderPlugin.ts'
import { isPlatformAdmin } from './platformAdmins.ts'
import { refreshReuseLogPlugin } from './refreshReuseLog.ts'
import { revokeAccountSessions } from './sessions.ts'
import { createSignInGate } from './signInGate.ts'
import { googleHostedDomain } from './signInPolicy.ts'
import { classifyWorkspaceError, workspacePlugin, workspacePluginPaths } from './workspacePlugin.ts'
import type { WorkspaceRefusal } from './workspacePlugin.ts'

export type { WorkspaceRefusal } from './workspacePlugin.ts'

/**
 * Builds Lumen's sign-in on Better Auth 1.7.28 (pinned for VEL-513).
 *
 * Google is the only way in. Email and password are off. Every Google
 * identity passes `signInGate` before Better Auth creates an account, links
 * one, or signs an existing account in again, so the invitation and domain
 * rules hold on every sign-in, not just the first.
 *
 * The rest of the server sees only the small `Authenticator` interface, so
 * nothing outside `packages/server/src/auth/` depends on Better Auth's types.
 */

/** Where the Better Auth endpoints live. Google's redirect URI is `<url>/v1/auth/callback/google`. */
export const AUTH_BASE_PATH = '/v1/auth'

/**
 * How long a session lasts: one working day. It is fixed from sign-in and
 * never extended by use, so a person signs in with Google at least daily, and
 * Google's own offboarding and MFA apply that often.
 */
export const SESSION_LIFETIME_SECONDS = 12 * 60 * 60

/**
 * Where Better Auth reads the client IP from. Empty for now, which means a
 * single-value x-forwarded-for.
 *
 * TODO(VEL-511): set ipAddressHeaders and trustedProxies to match the host's
 * proxy before the staging deploy (VEL-517). Until then a client can set
 * x-forwarded-for itself and pick its own rate-limit bucket. Worse, behind a
 * proxy that appends to the header, Better Auth finds no client IP at all,
 * every client lands in one shared bucket per path, and one client can lock
 * everyone out of sign-in.
 *
 * The audit log depends on this too. Sessions, and so `auth.signed_in`
 * entries, and refused sign-ins store the IP read here. Until VEL-511 it is
 * whatever the client claims, so the API calls it `clientReportedIp`.
 */
const IP_ADDRESS: NonNullable<BetterAuthAdvancedOptions['ipAddress']> = {}

/** Limits on starting sign-in and on Google's callback, per minute. */
export const SIGN_IN_LIMITS = {
  /** For a client Better Auth can tell apart by IP. Nobody needs more. */
  perClient: { sign_in: 10, callback: 20 },
  /**
   * For requests with no client IP, which all share one bucket per path. A
   * lockout then hits everyone, so the limit is higher. A client that wants
   * more can already send its own x-forwarded-for (see IP_ADDRESS), so the
   * higher shared limit gives an attacker nothing new.
   */
  shared: { sign_in: 60, callback: 60 },
} as const

/**
 * True when Better Auth cannot tell this client apart from others. getIP
 * returns null then, or 127.0.0.1 when NODE_ENV is "development" or "test"
 * (checked in 1.7.28), and both mean the shared bucket. ::1 is loopback too.
 */
function sharesRateLimitBucket(request: Request): boolean {
  const ip = getIP(request, { advanced: { ipAddress: IP_ADDRESS } })

  return ip === null || ip === '127.0.0.1' || ip === '::1'
}

/**
 * The client IP of a sign-in request, read the way Better Auth reads it for a
 * session (`db/internal-adapter.mjs` in 1.7.28: `getIP` over the endpoint's
 * headers), so a refused sign-in and a session record the same value.
 */
function clientIpOf(headers: Headers): string | null {
  return getIP(headers, { advanced: { ipAddress: IP_ADDRESS } })
}

function limitFor(kind: 'sign_in' | 'callback') {
  return (request: Request) => ({
    window: 60,
    max: sharesRateLimitBucket(request) ? SIGN_IN_LIMITS.shared[kind] : SIGN_IN_LIMITS.perClient[kind],
  })
}

/**
 * Per client IP, per path, over one minute. Better Auth's customRules may be
 * a function of the request (checked in 1.7.28), which lets the shared bucket
 * get a higher limit. Counts live in process memory: right for one server
 * instance, and lost on restart. Several instances would each count
 * separately, so a second instance needs `storage: 'database'` and a
 * rateLimit table.
 */
const RATE_LIMIT = {
  enabled: true,
  storage: 'memory' as const,
  window: 60,
  max: 100,
  customRules: {
    '/sign-in/*': limitFor('sign_in'),
    '/callback/*': limitFor('callback'),
  },
}

/**
 * Better Auth endpoints a request with a revoked session may still reach.
 * Starting sign-in and Google's callback go through the sign-in gate, which
 * applies the same rules. Sign-out only ends a session. Paths are relative to
 * AUTH_BASE_PATH; the callback is `/callback/:providerId`.
 */
const REVOCATION_EXEMPT_PATHS = ['/sign-in/social', '/sign-out'] as const
const REVOCATION_EXEMPT_PREFIX = '/callback/'

/** Better Auth's own endpoints that Lumen closes, relative to AUTH_BASE_PATH. */
export const CLOSED_CORE_PATHS = ['/update-user'] as const

/**
 * Lumen never calls Google after sign-in, so it keeps none of Google's
 * tokens. Merged into every account row Better Auth writes.
 */
const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null }

/** The signed-in platform account, as the rest of Lumen sees it. */
export interface AuthenticatedAccount {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface SessionLookupResult {
  readonly account: AuthenticatedAccount | null
  /**
   * Set-Cookie values the lookup produced, for example clearing the cookie of
   * a session that has expired. Forward them on the response.
   */
  readonly setCookies: readonly string[]
}

/**
 * Proof of who is calling, for a workspace change made on their behalf. The
 * plugin re-reads the session from it and applies its own checks as well as
 * Lumen's. Opaque outside `packages/server/src/auth/`: routes pass the request's
 * headers in, services pass the value through.
 */
export interface CallerCredentials {
  readonly headers: Headers
}

/** A workspace change either happened, or was refused for a reason the caller can act on. */
export type WorkspaceChange<Value> =
  | { readonly kind: 'done'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: WorkspaceRefusal }

/**
 * The audit entry for a change, given what the change returned. The service
 * supplies it, so it decides the actor, surface and details. It is written in
 * the same transaction as the change: if either fails, neither happens.
 */
export type AuditEntryFor<Value> = (value: Value) => AuditEntry

/**
 * The workspace changes services make through the organization plugin. Reads
 * do not come through here: they go through the scope (db/workspaceScope.ts).
 * Every role is typed as Lumen's; the database refuses any other (ADR-0003).
 * Every change writes its audit entry in its own transaction.
 */
export interface WorkspaceChanges {
  /** Adds an account to a workspace with no caller session. For the command line and other trusted code only. */
  readonly addMember: (
    input: { readonly workspaceId: string; readonly accountId: string; readonly role: WorkspaceRole },
    audit: AuditEntryFor<{ readonly memberId: string }>,
  ) => Promise<WorkspaceChange<{ readonly memberId: string }>>
  readonly updateMemberRole: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly memberId: string; readonly role: WorkspaceRole },
    audit: AuditEntryFor<null>,
  ) => Promise<WorkspaceChange<null>>
  readonly removeMember: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly memberId: string },
    audit: AuditEntryFor<null>,
  ) => Promise<WorkspaceChange<null>>
  readonly createInvitation: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly email: string; readonly role: WorkspaceRole },
    audit: AuditEntryFor<CreatedInvitation>,
  ) => Promise<WorkspaceChange<CreatedInvitation>>
  readonly cancelInvitation: (
    caller: CallerCredentials,
    input: { readonly invitationId: string },
    audit: AuditEntryFor<null>,
  ) => Promise<WorkspaceChange<null>>
  readonly acceptInvitation: (
    caller: CallerCredentials,
    input: { readonly invitationId: string },
    audit: AuditEntryFor<null>,
  ) => Promise<WorkspaceChange<null>>
  /** The person invited declines. The plugin marks the invitation rejected. */
  readonly rejectInvitation: (
    caller: CallerCredentials,
    input: { readonly invitationId: string },
    audit: AuditEntryFor<null>,
  ) => Promise<WorkspaceChange<null>>
  /**
   * Cancels an invitation and creates a new one for the same address and
   * role, with a fresh expiry. Both changes and both entries are one
   * transaction, so a failure leaves the old invitation as it was.
   */
  readonly replaceInvitation: (
    caller: CallerCredentials,
    input: { readonly invitationId: string; readonly workspaceId: string; readonly email: string; readonly role: WorkspaceRole },
    audit: { readonly cancelled: AuditEntryFor<null>; readonly created: AuditEntryFor<CreatedInvitation> },
  ) => Promise<WorkspaceChange<CreatedInvitation>>
}

export interface CreatedInvitation {
  readonly invitationId: string
  readonly expiresAt: Date
}

export interface Authenticator {
  /** Answers a request under AUTH_BASE_PATH: sign-in, the Google callback, sign-out. */
  readonly handle: (request: Request) => Promise<Response>
  /** Reads the session the request's cookies name, if it is live. Changes nothing. */
  readonly lookUpSession: (requestHeaders: Headers) => Promise<SessionLookupResult>
  /**
   * Ends every session of one account. Resolves with how many were ended.
   * `audit` gives the entry for that number, or null to record nothing; it is
   * written in the same transaction as the deletion.
   */
  readonly revokeSessions: (accountId: string, audit: (ended: number) => AuditEntry | null) => Promise<number>
  /** True when the request's cookies name a session, live or not. */
  readonly carriesSession: (requestHeaders: Headers) => boolean
  /**
   * True for an auth path that must be checked for revoked access before
   * Better Auth answers it. `path` is the full request path.
   */
  readonly guardsPath: (path: string) => boolean
  /** Set-Cookie values that clear every session cookie in the browser. */
  readonly expiredSessionCookies: readonly string[]
  /** Workspace changes through the organization plugin. */
  readonly workspaces: WorkspaceChanges
  /** Checks a key's secret. Refuses a key that is disabled, deleted or unknown. */
  readonly verifyApiKey: (secret: string) => Promise<ApiKeyCheck>
  /** The OAuth provider plugin's part of consent and discovery (VEL-550, ADR-0019). */
  readonly oauth: OAuthAuthority
}

/**
 * An authorisation request the plugin sent to the consent page, read from the
 * signed query it carries. The signature and expiry are checked, so nothing
 * here came from the browser unchecked.
 */
export interface OAuthConsentRequest {
  readonly clientId: string
  /** The scopes the client asked for, in the order it sent them. */
  readonly scopes: readonly string[]
  /** The resources it asked for (RFC 8707). */
  readonly resources: readonly string[]
  readonly redirectUri: string
  /** The `prompt` values asked for, such as `login` or `consent`. */
  readonly prompts: readonly string[]
  /** True when the request carries `max_age`. */
  readonly hasMaxAge: boolean
}

/** Where the browser goes after consent, or why the plugin refused to finish it. */
export type OAuthConsentOutcome = { readonly kind: 'redirect'; readonly url: string } | { readonly kind: 'refused'; readonly error: string }

export interface OAuthAuthority {
  /** Reads a signed query from the consent page. Null when the signature is wrong or it has expired. Changes nothing. */
  readonly readConsentRequest: (oauthQuery: string) => Promise<OAuthConsentRequest | null>
  /**
   * Finishes the consent the signed query is for: accepts with `scope` (null:
   * every scope asked for), or denies. The plugin stores its consent and an
   * authorisation code, outside Lumen's transactions (ADR-0019).
   */
  readonly completeConsent: (
    caller: CallerCredentials,
    input: { readonly oauthQuery: string; readonly accept: boolean; readonly scope: string | null },
  ) => Promise<OAuthConsentOutcome>
  /** The authorisation server metadata (RFC 8414), as the plugin builds it. */
  readonly serverMetadata: () => Promise<Readonly<Record<string, unknown>>>
}

/** Whether a secret names a live key, and if so which key and workspace it belongs to. */
export type ApiKeyCheck = { readonly kind: 'valid'; readonly keyId: string; readonly accountId: string } | { readonly kind: 'refused' }

export interface AuthDependencies {
  readonly config: AuthConfig
  readonly db: Database
  readonly logger: Logger
  readonly invitations: InvitationLookup
  /** The clock used to stamp accepted invitations. */
  readonly now: () => Date
}

async function findAccountEmail(db: Database, userId: string): Promise<string | null> {
  const rows = await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1)

  return rows[0]?.email ?? null
}

/** Ends an account's sessions and records it, in one transaction. */
function revokeSessionsRecorded(db: Database, accountId: string, audit: (ended: number) => AuditEntry | null): Promise<number> {
  return db.transaction(async (tx) => {
    const ended = await revokeAccountSessions(tx, accountId)
    const entry = audit(ended)

    if (entry !== null) {
      await recordAuditEntry(drizzleAuditWriter(tx), entry)
    }

    return ended
  })
}

/** The Better Auth options, separate so the types of `betterAuth` infer from one literal. */
function authOptions(dependencies: AuthDependencies) {
  const { config, db, logger, invitations, now } = dependencies
  const publicUrl = new URL(config.url)
  const workspaces = workspacePlugin({ mayCreateWorkspace: (accountId) => isPlatformAdmin(db, accountId) })
  const apiKeys = apiKeyPlugin()
  const oauth = oauthProviderPlugins(publicUrl)

  return {
    appName: 'Lumen',
    secret: config.secret,
    baseURL: publicUrl.origin,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: [publicUrl.origin],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user,
        session,
        account,
        verification,
        workspace,
        workspaceMember,
        workspaceInvitation,
        apiKey: apiKeyTable,
        [AUDIT_MODEL]: auditEntry,
        oauthClient,
        oauthResource,
        oauthClientResource,
        oauthRefreshToken,
        oauthAccessToken,
        oauthConsent,
        oauthClientAssertion,
      },
      // Creating an account writes a user and its Google account. Without a
      // transaction a failure between the two leaves a user who cannot sign in.
      transaction: true,
    }),
    plugins: [workspaces, apiKeys, auditLogPlugin(), oauth.registrationGuard, refreshReuseLogPlugin({ db, logger, now }), oauth.provider, oauth.clientMetadataDocuments],
    // The plugin's HTTP paths answer 404. Lumen's routes are the only way in
    // to workspaces, and they call the plugin server-side (ADR-0003).
    // update-user is closed too: a person's name comes from Google, and
    // other members see it, so nobody may set their own.
    // The OAuth plugin keeps only the paths an MCP client needs (VEL-550).
    disabledPaths: [...workspacePluginPaths(workspaces), ...apiKeyPluginPaths(apiKeys), ...oauthClosedPaths(oauth.provider), ...CLOSED_CORE_PATHS],
    emailAndPassword: { enabled: false },
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      disableSessionRefresh: true,
    },
    rateLimit: RATE_LIMIT,
    socialProviders: {
      google: {
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
        hd: googleHostedDomain(config.allowedDomains),
        // People often have a personal and a work Google account in one
        // browser. Asking every time stops Google silently picking the wrong one.
        prompt: 'select_account' as const,
        // Better Auth also accepts a Google ID token posted straight to
        // /sign-in/social. Lumen's only way in is the redirect flow, so that
        // second path is closed.
        disableIdTokenSignIn: true,
      },
    },
    account: {
      // Google is the only provider, so there is nothing to link. Turning it
      // off means an address can never gain a second way in.
      accountLinking: { enabled: false },
    },
    user: {
      validateUserInfo: createSignInGate({
        allowedDomains: config.allowedDomains,
        invitations,
        logger,
        // A refusal writes nothing else, so its entry is a write of its own.
        recordAudit: (entry) => recordAuditEntry(drizzleAuditWriter(db), entry),
        clientIpOf,
        bootstrap: config.bootstrapAdminEmail === null ? null : { email: config.bootstrapAdminEmail, open: (email) => openBootstrapInvitation(db, email) },
      }),
    },
    databaseHooks: {
      account: {
        create: { before: () => Promise.resolve({ data: NO_PROVIDER_TOKENS }) },
        // Better Auth writes fresh tokens on every repeat sign-in.
        update: { before: () => Promise.resolve({ data: NO_PROVIDER_TOKENS }) },
      },
      user: {
        create: {
          // Runs after the account's transaction commits. The audit entry is
          // not written here but by a trigger on the user table (migration
          // 0005), so it commits with the account. The log stream gets ids only.
          after: async (created: { readonly id: string }) => {
            logger.info('auth: account created', { userId: created.id })
          },
        },
      },
      session: {
        create: {
          // A session exists only once the gate has let the sign-in through.
          after: async (started: { readonly userId: string }) => {
            let email: string | null = null

            try {
              email = await findAccountEmail(db, started.userId)

              // Marked on every sign-in, not only when the account is
              // created. The first call sets the time and later ones change
              // nothing, so a failure here is put right by the next sign-in.
              if (email !== null) {
                await invitations.markAccepted(email, now())
                // `lumen bootstrap` or BOOTSTRAP_ADMIN_EMAIL (VEL-652). Like the
                // line above, a failure is put right by the next sign-in.
                const grant = await applyPendingAdminGrant(db, { accountId: started.userId, email })

                if (grant !== 'none') {
                  logger.info('auth: pending platform admin grant applied', { userId: started.userId, result: grant })
                }
              }
            } catch (error: unknown) {
              // The session is already written, so the person is signed in.
              // Failing the callback now would show them an error for a
              // sign-in that worked. Only a database error is expected here;
              // anything else is a bug and still fails the request.
              if (!(error instanceof DrizzleQueryError)) {
                throw error
              }

              logger.error('auth: could not record the invitation as accepted or apply a pending admin grant; the next sign-in retries', {
                userId: started.userId,
                error: safeErrorMessage(error),
              })
            }

            // The audit entry is written by a trigger on the session table
            // (migration 0005), in the same statement as the session. The log
            // stream gets ids only.
            logger.info('auth: signed in', { userId: started.userId })
          },
        },
      },
    },
    onAPIError: {
      // A refused sign-in lands back on the app, which shows the reason.
      errorURL: new URL('/', publicUrl).toString(),
    },
    advanced: {
      cookiePrefix: 'lumen',
      useSecureCookies: publicUrl.protocol === 'https:',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const },
      // Better Auth turns its origin check off by default when NODE_ENV is
      // "test" or TEST is set (checked in 1.7.28). Saying false here keeps the
      // check on everywhere, so the tests exercise it and a stray variable on
      // a server cannot disable it.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // See IP_ADDRESS for the TODO(VEL-511) and the lockout risk.
      ipAddress: IP_ADDRESS,
    },
    // Better Auth's usage reporting is off by default. Say so explicitly, so a
    // later default change cannot turn it on. The BETTER_AUTH_TELEMETRY
    // environment variable would still turn it on, so config.ts refuses to
    // start when it is set.
    telemetry: { enabled: false },
    logger: createBetterAuthLogger(logger),
  }
}

/** A Set-Cookie value that expires `name` with the attributes it was set with. */
function expiredCookie(name: string, attributes: { readonly secure?: boolean; readonly path?: string }): string {
  const parts = [`${name}=`, 'Max-Age=0', `Path=${attributes.path ?? '/'}`, 'HttpOnly', 'SameSite=Lax']

  return (attributes.secure === true ? [...parts, 'Secure'] : parts).join('; ')
}

/**
 * The Better Auth instance itself. Only `createAuth` and tests inside
 * `packages/server/src/auth/` use it, to reach the plugin directly.
 */
export function createBetterAuth(dependencies: AuthDependencies) {
  return betterAuth(authOptions(dependencies))
}

type BetterAuthInstance = ReturnType<typeof createBetterAuth>

/**
 * Runs one plugin call. A refusal Lumen expects becomes a `refused` result;
 * anything else is rethrown, so a bug still fails the request.
 */
async function change<Value>(call: () => Promise<Value>): Promise<WorkspaceChange<Value>> {
  try {
    return { kind: 'done', value: await call() }
  } catch (error: unknown) {
    // Another change got to the invitation first. To the caller it is gone.
    if (error instanceof InvitationNotPendingError) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    const refusal = classifyWorkspaceError(error)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/** Thrown inside a change when its invitation is no longer pending. The change rolls back. */
class InvitationNotPendingError extends Error {
  override readonly name = 'InvitationNotPendingError'
}

/**
 * Locks a workspace invitation row until the transaction ends, and throws
 * unless it is still pending. Call it first inside a change's transaction.
 *
 * The service checks the status before the change, outside the transaction,
 * and the plugin's `cancelInvitation` does not check it at all (1.7.28,
 * `routes/crud-invites.mjs:414`). Without the lock, a cancel and an accept at
 * the same moment could leave a cancelled invitation with a membership, and a
 * resend could undo another owner's cancel.
 *
 * The lock is an update that sets the status to what it already is, with
 * `status = 'pending'` in its condition. Postgres locks the row and, if
 * another transaction changed it first, waits and checks the condition again
 * against the committed row. The adapter returns no row when it matched none.
 */
async function lockPendingInvitation(auth: BetterAuthInstance, invitationId: string): Promise<void> {
  const { adapter } = await auth.$context

  requireActiveTransaction((await getCurrentDBAdapterAsyncLocalStorage()).getStore(), 'invitation lock')

  const locked = await (await getCurrentAdapter(adapter)).update<{ readonly id: string }>({
    model: 'invitation',
    where: [
      { field: 'id', value: invitationId },
      { field: 'status', value: 'pending' },
    ],
    update: { status: 'pending' },
  })

  if (locked === null || locked === undefined) {
    throw new InvitationNotPendingError(`Workspace invitation ${invitationId} is no longer pending`)
  }
}

/** The part of Better Auth's transaction store this module checks. */
interface TransactionStore {
  readonly isTransactionActive: boolean
}

/**
 * Throws unless a transaction is active. `getCurrentAdapter` falls back to
 * the plain adapter when no transaction is in the store (`context/
 * transaction.mjs:22`), which would write the audit row on its own and let
 * it commit without the change. Better to fail loudly. Pure.
 */
export function requireActiveTransaction(store: TransactionStore | undefined, action: string): void {
  if (store?.isTransactionActive !== true) {
    throw new Error(`No Better Auth transaction is active, so the ${action} audit entry would not commit with its change`)
  }
}

/**
 * Runs one plugin call and writes its audit entry, in one transaction.
 *
 * `runWithTransaction` opens a Drizzle transaction and holds Better Auth's
 * transaction adapter in AsyncLocalStorage while the call runs
 * (@better-auth/core 1.7.28, `context/transaction.mjs:69`). Every write the
 * organization plugin makes goes through `getCurrentAdapter(baseAdapter)`
 * (better-auth 1.7.28, `plugins/organization/adapter.mjs`), so it joins that
 * transaction, and so does the audit row written through the same adapter.
 * Where the plugin opens its own transaction (accepting an invitation,
 * `routes/crud-invites.mjs:295`), it joins this one, because one is already
 * active. Server-side `auth.api` calls do not reset that storage: only the
 * HTTP handler does (`auth/base.mjs:46`).
 *
 * The owner trigger (migration 0003) is deferred, so it runs at commit. When
 * it refuses, the commit fails, the audit row rolls back with the change, and
 * `change` turns the error into a `last_owner` refusal.
 */
async function changeRecorded<Value>(
  auth: BetterAuthInstance,
  call: () => Promise<Value>,
  audit: AuditEntryFor<Value>,
): Promise<WorkspaceChange<Value>> {
  return changesRecorded(auth, async (record) => {
    const value = await call()

    await record(audit(value))
    return value
  })
}

/** Writes one audit entry into the transaction that is active. */
type RecordInTransaction = (entry: AuditEntry) => Promise<void>

/**
 * Runs several plugin calls, and writes their audit entries, in one
 * transaction. `changeRecorded` explains why each write joins it. `run`
 * records each entry after the call it belongs to.
 */
async function changesRecorded<Value>(
  auth: BetterAuthInstance,
  run: (record: RecordInTransaction) => Promise<Value>,
): Promise<WorkspaceChange<Value>> {
  const { adapter } = await auth.$context
  const record: RecordInTransaction = async (entry) => {
    requireActiveTransaction((await getCurrentDBAdapterAsyncLocalStorage()).getStore(), entry.action)
    await recordAuditEntry(adapterAuditWriter(await getCurrentAdapter(adapter)), entry)
  }

  // runWithTransaction's declared type wraps an async callback's promise in
  // another; awaiting it here gives the value it resolves with.
  return change(async () => await runWithTransaction(adapter, () => run(record)))
}

/** Asks the plugin whether a secret names a live key. Reads only, apart from the plugin's last-request time. */
async function verifyApiKey(auth: BetterAuthInstance, secret: string): Promise<ApiKeyCheck> {
  const result = await auth.api.verifyApiKey({ body: { key: secret } })

  if (!result.valid || result.key === null) {
    return { kind: 'refused' }
  }

  return { kind: 'valid', keyId: result.key.id, accountId: result.key.referenceId }
}

/** Reads the plugin's signed query. The values are the plugin's own, so each is a plain string. Pure apart from the signature check. */
async function readConsentRequest(secret: string, oauthQuery: string): Promise<OAuthConsentRequest | null> {
  if (!(await verifyOAuthQueryParams(oauthQuery, secret))) {
    return null
  }

  const query = new URLSearchParams(oauthQuery)
  const clientId = query.get('client_id')
  const redirectUri = query.get('redirect_uri')

  if (clientId === null || redirectUri === null) {
    return null
  }

  return {
    clientId,
    scopes: (query.get('scope') ?? '').split(' ').filter((scope) => scope.length > 0),
    resources: query.getAll('resource'),
    redirectUri,
    prompts: (query.get('prompt') ?? '').split(' ').filter((prompt) => prompt.length > 0),
    hasMaxAge: query.has('max_age'),
  }
}

const consentAnswerSchema = z.object({ url: z.string().min(1) })

/**
 * Calls the plugin's consent endpoint in-process. Its HTTP path is closed, so
 * Lumen's route, which records the approval first, is the only way in. A
 * refusal the plugin raises (an expired query, a session gone) comes back as
 * `refused`; anything else is a bug and is thrown.
 */
async function completeConsent(
  auth: BetterAuthInstance,
  caller: CallerCredentials,
  input: { readonly oauthQuery: string; readonly accept: boolean; readonly scope: string | null },
): Promise<OAuthConsentOutcome> {
  try {
    const answer = await auth.api.oauth2Consent({
      headers: caller.headers,
      body: { accept: input.accept, oauth_query: input.oauthQuery, ...(input.scope === null ? {} : { scope: input.scope }) },
    })

    return { kind: 'redirect', url: consentAnswerSchema.parse(answer).url }
  } catch (error: unknown) {
    if (!(error instanceof APIError)) {
      throw error
    }

    const body = z.object({ error: z.string() }).safeParse(error.body)

    return { kind: 'refused', error: body.success ? body.data.error : 'invalid_request' }
  }
}

function workspaceChanges(auth: BetterAuthInstance): WorkspaceChanges {
  return {
    addMember: (input, audit) =>
      changeRecorded(
        auth,
        async () => {
          const added = await auth.api.addMember({
            body: { userId: input.accountId, organizationId: input.workspaceId, role: input.role },
          })

          if (added === null) {
            throw new Error(`The organization plugin added no member for account ${input.accountId} in workspace ${input.workspaceId}`)
          }

          return { memberId: added.id }
        },
        audit,
      ),

    updateMemberRole: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          await auth.api.updateMemberRole({
            headers: caller.headers,
            body: { memberId: input.memberId, role: input.role, organizationId: input.workspaceId },
          })
          return null
        },
        audit,
      ),

    removeMember: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          await auth.api.removeMember({
            headers: caller.headers,
            body: { memberIdOrEmail: input.memberId, organizationId: input.workspaceId },
          })
          return null
        },
        audit,
      ),

    createInvitation: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          const created = await auth.api.createInvitation({
            headers: caller.headers,
            body: { email: input.email, role: input.role, organizationId: input.workspaceId },
          })

          return { invitationId: created.id, expiresAt: new Date(created.expiresAt) }
        },
        audit,
      ),

    cancelInvitation: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          await lockPendingInvitation(auth, input.invitationId)
          await auth.api.cancelInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } })
          return null
        },
        audit,
      ),

    acceptInvitation: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          await lockPendingInvitation(auth, input.invitationId)
          await auth.api.acceptInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } })
          return null
        },
        audit,
      ),

    // `rejectInvitation` in 1.7.28 (`routes/crud-invites.mjs:357`) checks the
    // caller is the recipient and the invitation is pending, then sets its
    // status to "rejected". It does not check expiry; the service does.
    rejectInvitation: (caller, input, audit) =>
      changeRecorded(
        auth,
        async () => {
          await lockPendingInvitation(auth, input.invitationId)
          await auth.api.rejectInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } })
          return null
        },
        audit,
      ),

    // Cancel first, so the partial unique index (one pending invitation per
    // address) allows the new one. The plugin reads through the same
    // transaction adapter as it writes (`adapter.mjs`), so its own "already
    // invited" check sees the cancellation.
    replaceInvitation: (caller, input, audit) =>
      changesRecorded(auth, async (record) => {
        await lockPendingInvitation(auth, input.invitationId)
        await auth.api.cancelInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } })
        await record(audit.cancelled(null))

        const created = await auth.api.createInvitation({
          headers: caller.headers,
          body: { email: input.email, role: input.role, organizationId: input.workspaceId },
        })
        const replacement = { invitationId: created.id, expiresAt: new Date(created.expiresAt) }

        await record(audit.created(replacement))
        return replacement
      }),
  }
}

/** Builds the authenticator from parsed config. No globals: everything arrives in `dependencies`. */
export function createAuth(dependencies: AuthDependencies): Authenticator {
  const options = authOptions(dependencies)
  const auth = betterAuth(options)
  // Better Auth's own cookie names and attributes for these options,
  // including the __Secure- prefix over https.
  const cookies = getCookies(options)

  return {
    handle: (request) => auth.handler(request),

    lookUpSession: async (requestHeaders) => {
      const { headers, response } = await auth.api.getSession({ headers: requestHeaders, returnHeaders: true })
      const setCookies = headers.getSetCookie()

      if (response === null) {
        return { account: null, setCookies }
      }

      return {
        account: { id: response.user.id, name: response.user.name, email: response.user.email },
        setCookies,
      }
    },

    revokeSessions: (accountId, audit) => revokeSessionsRecorded(dependencies.db, accountId, audit),

    carriesSession: (requestHeaders) => {
      const header = requestHeaders.get('cookie')

      return header !== null && parseCookies(header).has(cookies.sessionToken.name)
    },

    guardsPath: (path) => {
      if (!path.startsWith(`${AUTH_BASE_PATH}/`)) {
        return false
      }

      const relative = path.slice(AUTH_BASE_PATH.length)

      return !REVOCATION_EXEMPT_PATHS.some((exempt) => exempt === relative) && !relative.startsWith(REVOCATION_EXEMPT_PREFIX)
    },

    expiredSessionCookies: [
      expiredCookie(cookies.sessionToken.name, cookies.sessionToken.attributes),
      expiredCookie(cookies.sessionData.name, cookies.sessionData.attributes),
      expiredCookie(cookies.dontRememberToken.name, cookies.dontRememberToken.attributes),
    ],

    workspaces: workspaceChanges(auth),
    verifyApiKey: (secret) => verifyApiKey(auth, secret),
    oauth: {
      readConsentRequest: (oauthQuery) => readConsentRequest(dependencies.config.secret, oauthQuery),
      completeConsent: (caller, input) => completeConsent(auth, caller, input),
      serverMetadata: async () => z.record(z.string(), z.unknown()).parse(await auth.api.getOAuthServerConfig()),
    },
  }
}
