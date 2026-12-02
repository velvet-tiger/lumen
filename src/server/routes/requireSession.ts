import type { Context, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'

import type { Actor } from '../actor.ts'
import type { AuditSurface } from '../audit/events.ts'
import type { Authenticator } from '../auth/createAuth.ts'
import type { Logger } from '../logger.ts'
import { isWriteMethod, refuseRateLimited, takeRequest } from '../rateLimit/rateLimitRefusal.ts'
import type { RateLimiting } from '../rateLimit/rateLimitRefusal.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import { assessSession, endRevokedSessions } from '../services/session.ts'
import type { SessionAccessRules, SignedInAccount } from '../services/session.ts'
import { refusesCookieChange } from './requestRules.ts'

/**
 * Who a request is, shared by every route that needs a caller.
 *
 * Two guards. `requireSession` accepts only a signed-in person's session
 * cookie, and it is the default for every route a person alone reaches.
 * `requireCaller` also accepts a workspace API key (VEL-542), in an
 * `Authorization: Bearer` header. Only the routes a key needs use it: the
 * record, link, tag and handbook routes, the record types, owner candidates,
 * link targets and rail sections. `KEY_ROUTE_PREFIXES` in
 * `apiKeyAccess.test.ts` is the authoritative list, checked against every
 * route the app registers, so a key reaches nothing else.
 *
 * A session is only as good as the access behind it. Each cookie check reads
 * the session, then re-checks the invitation and domain. If access was
 * withdrawn it ends every session of that account, clears the browser's
 * session cookies, and answers 401.
 *
 * Both guards then count the request against its credential's limits
 * (VEL-549). A refused or missing credential has already had its 401, so only a
 * proved credential is counted. The guards run once per request, so a request
 * is counted once.
 */

export interface SessionCheckDependencies {
  readonly auth: Authenticator
  readonly access: SessionAccessRules
  readonly logger: Logger
  readonly apiKeys: Pick<ApiKeyService, 'authenticate'>
  /** Per-credential request limits (VEL-549). */
  readonly rateLimits: RateLimiting
  /** Lumen's public origin. A cookie change from any other origin is not counted. */
  readonly publicOrigin: string
}

/**
 * How a request proved who it is. Browsers send a session cookie on their own,
 * so checks that exist only for that reason, such as the Origin check, key off
 * `session_cookie`. A key is sent on purpose, so it skips them.
 */
export type RequestCredential = 'session_cookie' | 'api_key'

/** The surface a request's changes are recorded under in the audit log. */
export function surfaceOf(credential: RequestCredential): AuditSurface {
  switch (credential) {
    case 'session_cookie':
      return 'ui'
    case 'api_key':
      return 'api'
  }
}

/** What the guards put on the context for the handler. */
export interface SessionVariables {
  readonly actor: Actor
  readonly credential: RequestCredential
}

type SessionCheck =
  | { readonly kind: 'none'; readonly setCookies: readonly string[] }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'allowed'; readonly account: SignedInAccount; readonly setCookies: readonly string[] }

/**
 * Counts the request against the actor's credential, then sets the actor and
 * goes on, or answers 429. A write is any method but GET, HEAD and OPTIONS.
 *
 * A cookie change from another origin is not counted, so a page on another
 * origin cannot spend a person's budget. The guard does not answer it:
 * `requireSameOriginForCookies`, which every route taking changes runs after
 * the guard, answers 403. That middleware's place is the route's choice. The
 * admin routes run it after their platform admin check, so anyone else gets
 * 404 there first (ADR-0005).
 */
async function admit(
  c: Context<{ Variables: SessionVariables }>,
  next: () => Promise<void>,
  actor: Actor,
  credential: RequestCredential,
  dependencies: SessionCheckDependencies,
  ownOrigin: string,
): Promise<Response | undefined> {
  const crossOriginCookieChange = credential === 'session_cookie' && refusesCookieChange(c.req.method, c.req.header('origin'), ownOrigin)

  if (!crossOriginCookieChange) {
    const decision = takeRequest(dependencies.rateLimits.limiter, actor, isWriteMethod(c.req.method))

    if (decision.kind === 'refused') {
      return refuseRateLimited(c, decision, { actor, surface: surfaceOf(credential) }, dependencies)
    }
  }

  c.set('actor', actor)
  c.set('credential', credential)
  await next()
  return undefined
}

function unauthenticated(c: Context): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error: 'unauthenticated' }, 401)
}

/**
 * Reads and re-checks the request's session. Ends it, and clears its cookies
 * on `c`, when access was withdrawn. Otherwise it returns the lookup's
 * Set-Cookie values rather than writing them, because only a caller that
 * builds the response can send them: Hono drops headers set on `c` when the
 * next handler returns its own Response, as Better Auth's handler does.
 */
async function checkSession(c: Context, dependencies: SessionCheckDependencies): Promise<SessionCheck> {
  const { account, setCookies } = await dependencies.auth.lookUpSession(c.req.raw.headers)

  if (account === null) {
    return { kind: 'none', setCookies }
  }

  const assessment = await assessSession(account, dependencies.access)

  if (assessment.kind === 'allowed') {
    return { kind: 'allowed', account, setCookies }
  }

  await endRevokedSessions(account, assessment.reason, surfaceOf('session_cookie'), {
    revokeSessions: dependencies.auth.revokeSessions,
    logger: dependencies.logger,
  })

  for (const cookie of dependencies.auth.expiredSessionCookies) {
    c.header('Set-Cookie', cookie, { append: true })
  }

  return { kind: 'revoked' }
}

/**
 * Lets the request through only with a live session cookie whose access still
 * holds. A key is refused here, whatever it says.
 */
export function requireSession(dependencies: SessionCheckDependencies): MiddlewareHandler<{ Variables: SessionVariables }> {
  const ownOrigin = new URL(dependencies.publicOrigin).origin

  return createMiddleware<{ Variables: SessionVariables }>(async (c, next) => {
    // Two route groups can both guard one path. The first check stands for the
    // request; a second would read the session again for nothing.
    if (c.get('credential') !== undefined) {
      await next()
      return
    }

    const check = await checkSession(c, dependencies)

    if (check.kind !== 'revoked') {
      for (const cookie of check.setCookies) {
        c.header('Set-Cookie', cookie, { append: true })
      }
    }

    if (check.kind !== 'allowed') {
      return unauthenticated(c)
    }

    return admit(c, next, { kind: 'account', account: check.account }, 'session_cookie', dependencies, ownOrigin)
  })
}

/**
 * The secret in an `Authorization: Bearer` header, or null when the header is
 * another kind. The scheme name is case-insensitive (RFC 7235 §2.1); the
 * secret is kept exactly as sent.
 */
export function bearerSecret(authorization: string): string | null {
  const match = /^bearer (\S+)$/iu.exec(authorization)

  return match === null ? null : (match[1] ?? null)
}

/**
 * Lets the request through with either a live session cookie or a workspace
 * API key (VEL-542). A request that carries an Authorization header is judged
 * by that header alone: a refused key is not retried as a cookie.
 */
export function requireCaller(dependencies: SessionCheckDependencies): MiddlewareHandler<{ Variables: SessionVariables }> {
  const cookieGuard = requireSession(dependencies)
  const ownOrigin = new URL(dependencies.publicOrigin).origin

  return createMiddleware<{ Variables: SessionVariables }>(async (c, next) => {
    if (c.get('credential') !== undefined) {
      await next()
      return
    }

    const authorization = c.req.header('authorization')

    if (authorization === undefined) {
      return cookieGuard(c, next)
    }

    const secret = bearerSecret(authorization)

    if (secret === null) {
      return unauthenticated(c)
    }

    const authentication = await dependencies.apiKeys.authenticate(secret, surfaceOf('api_key'))

    if (authentication.kind === 'refused') {
      return unauthenticated(c)
    }

    return admit(c, next, { kind: 'api_key', key: authentication.key }, 'api_key', dependencies, ownOrigin)
  })
}

/**
 * The signed-in account of a route only a person reaches. `requireSession`
 * guards those routes and refuses a key, so the account is always there. A
 * request without one means a route was wired to the wrong guard.
 */
export function accountOf(c: Context<{ Variables: SessionVariables }>): SignedInAccount {
  const actor = c.get('actor')

  if (actor.kind !== 'account') {
    throw new Error(`${c.req.method} ${c.req.path} is a route for a signed-in person, but the request came with a ${actor.kind}`)
  }

  return actor.account
}

/**
 * Sits in front of Better Auth's own endpoints. Better Auth would accept a
 * live session whose access was withdrawn, for example on get-session or
 * update-user. A request that carries a session cookie, on a path the
 * authenticator guards, gets the same check as `requireSession`. A request
 * with no session, or a cookie naming no live session, goes on to Better
 * Auth, which answers it as it would.
 */
export function guardAuthEndpoints(dependencies: SessionCheckDependencies): MiddlewareHandler {
  return createMiddleware(async (c, next) => {
    if (!dependencies.auth.guardsPath(c.req.path) || !dependencies.auth.carriesSession(c.req.raw.headers)) {
      await next()
      return
    }

    const check = await checkSession(c, dependencies)

    if (check.kind === 'revoked') {
      return unauthenticated(c)
    }

    await next()
  })
}
