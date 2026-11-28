import { Hono } from 'hono'

import type { Authenticator } from '../auth/createAuth.ts'
import { describeSession } from '../services/session.ts'

export const SESSION_PATH = '/v1/session'

/**
 * GET /v1/session: the signed-in account and its workspaces, or 401 when the
 * request carries no live session. The UI calls it on load to decide between
 * the app and the sign-in page.
 */
export function sessionRoutes(dependencies: { readonly auth: Authenticator }): Hono {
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

    return c.json(describeSession(account), 200)
  })

  return routes
}
