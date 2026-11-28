import { eq } from 'drizzle-orm'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'

import type { AuthConfig } from '../config.ts'
import type { Database } from '../db/connection.ts'
import { account, session, user, verification } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { createBetterAuthLogger } from './betterAuthLogger.ts'
import type { InvitationLookup } from './invitations.ts'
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

/** The signed-in platform account, as the rest of Lumen sees it. */
export interface AuthenticatedAccount {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface SessionLookupResult {
  readonly account: AuthenticatedAccount | null
  /**
   * Set-Cookie values the lookup produced. Better Auth slides a session's
   * expiry forward as it is used, and these carry the new expiry to the
   * browser. Forward them on the response.
   */
  readonly setCookies: readonly string[]
}

export interface Authenticator {
  /** Answers a request under AUTH_BASE_PATH: sign-in, the Google callback, sign-out. */
  readonly handle: (request: Request) => Promise<Response>
  /** Reads the session the request's cookies name, if it is live. */
  readonly lookUpSession: (requestHeaders: Headers) => Promise<SessionLookupResult>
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
    socialProviders: {
      google: {
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
        hd: googleHostedDomain(config.allowedDomains),
        // People often have a personal and a work Google account in one
        // browser. Asking every time stops Google silently picking the wrong one.
        prompt: 'select_account' as const,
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
            const email = await findAccountEmail(db, started.userId)

            // Marked on every sign-in, not only when the account is created.
            // The first call sets the time and later ones change nothing, so
            // if the first attempt failed after the account was written, the
            // next sign-in still records the acceptance.
            if (email !== null) {
              await invitations.markAccepted(email, now())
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
    },
    // Better Auth's usage reporting is off by default. Say so explicitly, so a
    // later default change cannot turn it on. The BETTER_AUTH_TELEMETRY
    // environment variable can still turn it on; deployments must not set it.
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
  }
}
