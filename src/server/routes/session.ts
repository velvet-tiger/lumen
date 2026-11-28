import { Hono } from 'hono'

import type { Authenticator } from '../auth/createAuth.ts'
import type { Logger } from '../logger.ts'
import { assessSession, endRevokedSessions } from '../services/session.ts'
import type { SessionAccessRules } from '../services/session.ts'

export const SESSION_PATH = '/v1/session'

export interface SessionRouteDependencies {
  readonly auth: Authenticator
  readonly access: SessionAccessRules
  readonly logger: Logger
}

/**
 * GET /v1/session: the signed-in account and its workspaces, or 401 when the
 * request carries no live session. The UI calls it on load to decide between
 * the app and the sign-in page.
 *
 * A session whose account is no longer invited, or no longer in an allowed
 * domain, is ended here and answers 401.
 */
export function sessionRoutes(dependencies: SessionRouteDependencies): Hono {
  const routes = new Hono()

  routes.get(SESSION_PATH, async (c) => {
    const { account, setCookies } = await dependencies.auth.lookUpSession(c.req.raw.headers)

    c.header('Cache-Control', 'no-store')

    for (const cookie of setCookies) {
      c.header('Set-Cookie', cookie, { append: true })
    }

    if (account === null) {
      return c.json({ error: 'unauthenticated' }, 401)
    }

    const assessment = await assessSession(account, dependencies.access)

    if (assessment.kind === 'revoked') {
      await endRevokedSessions(account, assessment.reason, {
        revokeSessions: dependencies.auth.revokeSessions,
        logger: dependencies.logger,
      })
      return c.json({ error: 'unauthenticated' }, 401)
    }

    return c.json(assessment.view, 200)
  })

  return routes
}
