import type { Context, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'

import type { AuditSurface } from '../audit/events.ts'
import type { Authenticator } from '../auth/createAuth.ts'
import type { Logger } from '../logger.ts'
import { assessSession, endRevokedSessions } from '../services/session.ts'
import type { SessionAccessRules, SignedInAccount } from '../services/session.ts'

/**
 * Session checks shared by every route that needs a signed-in person.
 *
 * A session is only as good as the access behind it. Each check reads the
 * session, then re-checks the invitation and domain. If access was withdrawn
 * it ends every session of that account, clears the browser's session
 * cookies, and answers 401.
 */

export interface SessionCheckDependencies {
  readonly auth: Authenticator
  readonly access: SessionAccessRules
  readonly logger: Logger
}

/**
 * How a request proved who it is. Only a session cookie for now. API keys
 * (LIT-36) will add their own kind, and checks that exist only because
 * browsers send cookies on their own, such as the Origin check, key off this.
 */
export type RequestCredential = 'session_cookie'

/**
 * The surface a request's changes are recorded under in the audit log. Only
 * the browser holds a session cookie, so a cookie means the UI. An API key
 * (LIT-36) will mean the API.
 */
export function surfaceOf(credential: RequestCredential): AuditSurface {
  switch (credential) {
    case 'session_cookie':
      return 'ui'
  }
}

/** What `requireSession` puts on the context for the handler. */
export interface SessionVariables {
  readonly account: SignedInAccount
  readonly credential: RequestCredential
}

type SessionCheck =
  | { readonly kind: 'none'; readonly setCookies: readonly string[] }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'allowed'; readonly account: SignedInAccount; readonly setCookies: readonly string[] }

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

/** Lets the request through only with a live session whose access still holds. */
export function requireSession(
  dependencies: SessionCheckDependencies,
): MiddlewareHandler<{ Variables: SessionVariables }> {
  return createMiddleware<{ Variables: SessionVariables }>(async (c, next) => {
    // Two route groups can both guard one path, such as the workspace and
    // record routes under /v1/workspaces. The first check stands for the
    // request; a second would read the session again for nothing.
    const checked: RequestCredential | undefined = c.get('credential')

    if (checked !== undefined) {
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

    c.set('account', check.account)
    c.set('credential', 'session_cookie')
    await next()
  })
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
