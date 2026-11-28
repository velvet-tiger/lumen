import { Hono } from 'hono'

import { describeSession } from '../services/session.ts'
import { requireSession } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'

export const SESSION_PATH = '/v1/session'

/**
 * GET /v1/session: the signed-in account and its workspaces, or 401 when the
 * request carries no live session, or one whose access was withdrawn (see
 * requireSession). The UI calls it on load to decide between the app and the
 * sign-in page.
 */
export function sessionRoutes(dependencies: SessionCheckDependencies): Hono<{ Variables: SessionVariables }> {
  const routes = new Hono<{ Variables: SessionVariables }>()

  routes.get(SESSION_PATH, requireSession(dependencies), (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(describeSession(c.get('account')), 200)
  })

  return routes
}
