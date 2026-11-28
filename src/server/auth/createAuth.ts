import { DrizzleQueryError, eq } from 'drizzle-orm'
import { betterAuth } from 'better-auth'
import type { BetterAuthAdvancedOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { getIP } from 'better-auth/api'
import { getCookies, parseCookies } from 'better-auth/cookies'

import type { AuthConfig } from '../config.ts'
import type { Database } from '../db/connection.ts'
import { account, session, user, verification, workspace, workspaceInvitation, workspaceMember } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { createBetterAuthLogger } from './betterAuthLogger.ts'
import type { InvitationLookup } from './invitations.ts'
import { isPlatformAdmin } from './platformAdmins.ts'
import { revokeAccountSessions } from './sessions.ts'
import { createSignInGate } from './signInGate.ts'
import { googleHostedDomain } from './signInPolicy.ts'
import { classifyWorkspaceError, workspacePlugin, workspacePluginPaths } from './workspacePlugin.ts'
import type { WorkspaceRefusal } from './workspacePlugin.ts'

export type { WorkspaceRefusal } from './workspacePlugin.ts'

/**
 * Builds Lumen's sign-in on Better Auth 1.7.28 (pinned for LIT-7).
 *
 * Google is the only way in. Email and password are off. Every Google
 * identity passes `signInGate` before Better Auth creates an account, links
 * one, or signs an existing account in again, so the invitation and domain
 * rules hold on every sign-in, not just the first.
 *
 * The rest of the server sees only the small `Authenticator` interface, so
 * nothing outside `src/server/auth/` depends on Better Auth's types.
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
 * TODO(LIT-5): set ipAddressHeaders and trustedProxies to match the host's
 * proxy before the staging deploy (LIT-11). Until then a client can set
 * x-forwarded-for itself and pick its own rate-limit bucket. Worse, behind a
 * proxy that appends to the header, Better Auth finds no client IP at all,
 * every client lands in one shared bucket per path, and one client can lock
 * everyone out of sign-in.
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
 * Lumen's. Opaque outside `src/server/auth/`: routes pass the request's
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
 * The workspace changes services make through the organization plugin. Reads
 * do not come through here: they go through the scope (db/workspaceScope.ts).
 * Every role is typed as Lumen's; the database refuses any other (ADR-0003).
 */
export interface WorkspaceChanges {
  /** Adds an account to a workspace with no caller session. For the command line and other trusted code only. */
  readonly addMember: (input: {
    readonly workspaceId: string
    readonly accountId: string
    readonly role: WorkspaceRole
  }) => Promise<WorkspaceChange<{ readonly memberId: string }>>
  readonly updateMemberRole: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly memberId: string; readonly role: WorkspaceRole },
  ) => Promise<WorkspaceChange<null>>
  readonly removeMember: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly memberId: string },
  ) => Promise<WorkspaceChange<null>>
  readonly createInvitation: (
    caller: CallerCredentials,
    input: { readonly workspaceId: string; readonly email: string; readonly role: WorkspaceRole },
  ) => Promise<WorkspaceChange<{ readonly invitationId: string; readonly expiresAt: Date }>>
  readonly cancelInvitation: (caller: CallerCredentials, input: { readonly invitationId: string }) => Promise<WorkspaceChange<null>>
  readonly acceptInvitation: (caller: CallerCredentials, input: { readonly invitationId: string }) => Promise<WorkspaceChange<null>>
}

export interface Authenticator {
  /** Answers a request under AUTH_BASE_PATH: sign-in, the Google callback, sign-out. */
  readonly handle: (request: Request) => Promise<Response>
  /** Reads the session the request's cookies name, if it is live. Changes nothing. */
  readonly lookUpSession: (requestHeaders: Headers) => Promise<SessionLookupResult>
  /** Ends every session of one account. Resolves with how many were ended. */
  readonly revokeSessions: (accountId: string) => Promise<number>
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
}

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

/** The Better Auth options, separate so the types of `betterAuth` infer from one literal. */
function authOptions(dependencies: AuthDependencies) {
  const { config, db, logger, invitations, now } = dependencies
  const publicUrl = new URL(config.url)
  const workspaces = workspacePlugin({ mayCreateWorkspace: (accountId) => isPlatformAdmin(db, accountId) })

  return {
    appName: 'Lumen',
    secret: config.secret,
    baseURL: publicUrl.origin,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: [publicUrl.origin],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user, session, account, verification, workspace, workspaceMember, workspaceInvitation },
      // Creating an account writes a user and its Google account. Without a
      // transaction a failure between the two leaves a user who cannot sign in.
      transaction: true,
    }),
    plugins: [workspaces],
    // The plugin's HTTP paths answer 404. Lumen's routes are the only way in
    // to workspaces, and they call the plugin server-side (ADR-0003).
    // update-user is closed too: a person's name comes from Google, and
    // other members see it, so nobody may set their own.
    disabledPaths: [...workspacePluginPaths(workspaces), ...CLOSED_CORE_PATHS],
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
      validateUserInfo: createSignInGate({ allowedDomains: config.allowedDomains, invitations, logger }),
    },
    databaseHooks: {
      account: {
        create: { before: () => Promise.resolve({ data: NO_PROVIDER_TOKENS }) },
        // Better Auth writes fresh tokens on every repeat sign-in.
        update: { before: () => Promise.resolve({ data: NO_PROVIDER_TOKENS }) },
      },
      user: {
        create: {
          // Runs after the account's transaction commits.
          after: async (created: { readonly id: string; readonly email: string }) => {
            // TODO(LIT-13): write this to the audit log, not just the log stream.
            logger.info('auth: account created', { userId: created.id, email: created.email })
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
              }
            } catch (error: unknown) {
              // The session is already written, so the person is signed in.
              // Failing the callback now would show them an error for a
              // sign-in that worked. Only a database error is expected here;
              // anything else is a bug and still fails the request.
              if (!(error instanceof DrizzleQueryError)) {
                throw error
              }

              logger.error('auth: could not record the invitation as accepted; the next sign-in retries', {
                userId: started.userId,
                error: safeErrorMessage(error),
              })
            }

            // TODO(LIT-13): write this to the audit log, not just the log stream.
            logger.info('auth: signed in', { userId: started.userId, email })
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
      // See IP_ADDRESS for the TODO(LIT-5) and the lockout risk.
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
 * `src/server/auth/` use it, to reach the plugin directly.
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
    const refusal = classifyWorkspaceError(error)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

function workspaceChanges(auth: BetterAuthInstance): WorkspaceChanges {
  return {
    addMember: async (input) => {
      const result = await change(() =>
        auth.api.addMember({ body: { userId: input.accountId, organizationId: input.workspaceId, role: input.role } }),
      )

      if (result.kind === 'refused') {
        return result
      }

      if (result.value === null) {
        throw new Error(`The organization plugin added no member for account ${input.accountId} in workspace ${input.workspaceId}`)
      }

      return { kind: 'done', value: { memberId: result.value.id } }
    },

    updateMemberRole: async (caller, input) => {
      const result = await change(() =>
        auth.api.updateMemberRole({
          headers: caller.headers,
          body: { memberId: input.memberId, role: input.role, organizationId: input.workspaceId },
        }),
      )

      return result.kind === 'refused' ? result : { kind: 'done', value: null }
    },

    removeMember: async (caller, input) => {
      const result = await change(() =>
        auth.api.removeMember({
          headers: caller.headers,
          body: { memberIdOrEmail: input.memberId, organizationId: input.workspaceId },
        }),
      )

      return result.kind === 'refused' ? result : { kind: 'done', value: null }
    },

    createInvitation: async (caller, input) => {
      const result = await change(() =>
        auth.api.createInvitation({
          headers: caller.headers,
          body: { email: input.email, role: input.role, organizationId: input.workspaceId },
        }),
      )

      if (result.kind === 'refused') {
        return result
      }

      return { kind: 'done', value: { invitationId: result.value.id, expiresAt: new Date(result.value.expiresAt) } }
    },

    cancelInvitation: async (caller, input) => {
      const result = await change(() =>
        auth.api.cancelInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } }),
      )

      return result.kind === 'refused' ? result : { kind: 'done', value: null }
    },

    acceptInvitation: async (caller, input) => {
      const result = await change(() =>
        auth.api.acceptInvitation({ headers: caller.headers, body: { invitationId: input.invitationId } }),
      )

      return result.kind === 'refused' ? result : { kind: 'done', value: null }
    },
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

    revokeSessions: (accountId) => revokeAccountSessions(dependencies.db, accountId),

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
  }
}
