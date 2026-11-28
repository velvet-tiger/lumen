import { DrizzleQueryError, eq } from 'drizzle-orm'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'

import type { AuthConfig } from '../config.ts'
import type { Database } from '../db/connection.ts'
import { account, session, user, verification } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { createBetterAuthLogger } from './betterAuthLogger.ts'
import type { InvitationLookup } from './invitations.ts'
import { revokeAccountSessions } from './sessions.ts'
import { createSignInGate } from './signInGate.ts'
import { googleHostedDomain } from './signInPolicy.ts'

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
 * Per client IP, per path, over one minute. Sign-in start and the Google
 * callback get tighter limits than the default; nobody needs ten sign-ins a
 * minute. Counts live in process memory: right for one server instance, and
 * lost on restart. Several instances would each count separately, so a
 * second instance needs `storage: 'database'` and a rateLimit table.
 */
const RATE_LIMIT = {
  enabled: true,
  storage: 'memory' as const,
  window: 60,
  max: 100,
  customRules: {
    '/sign-in/*': { window: 60, max: 10 },
    '/callback/*': { window: 60, max: 20 },
  },
}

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

export interface Authenticator {
  /** Answers a request under AUTH_BASE_PATH: sign-in, the Google callback, sign-out. */
  readonly handle: (request: Request) => Promise<Response>
  /** Reads the session the request's cookies name, if it is live. Changes nothing. */
  readonly lookUpSession: (requestHeaders: Headers) => Promise<SessionLookupResult>
  /** Ends every session of one account. Resolves with how many were ended. */
  readonly revokeSessions: (accountId: string) => Promise<number>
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

  return {
    appName: 'Lumen',
    secret: config.secret,
    baseURL: publicUrl.origin,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: [publicUrl.origin],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user, session, account, verification },
      // Creating an account writes a user and its Google account. Without a
      // transaction a failure between the two leaves a user who cannot sign in.
      transaction: true,
    }),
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
      // TODO(LIT-5): once the host is chosen, set ipAddress.ipAddressHeaders
      // and ipAddress.trustedProxies to match its proxy. Until then Better
      // Auth trusts a single-value x-forwarded-for, which a client can set
      // when nothing in front of Lumen overwrites it, and a request with no
      // IP shares one rate-limit bucket per path.
    },
    // Better Auth's usage reporting is off by default. Say so explicitly, so a
    // later default change cannot turn it on. The BETTER_AUTH_TELEMETRY
    // environment variable would still turn it on, so config.ts refuses to
    // start when it is set.
    telemetry: { enabled: false },
    logger: createBetterAuthLogger(logger),
  }
}

/** Builds the authenticator from parsed config. No globals: everything arrives in `dependencies`. */
export function createAuth(dependencies: AuthDependencies): Authenticator {
  const auth = betterAuth(authOptions(dependencies))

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
  }
}
