import { Hono } from 'hono'

import { AUTH_BASE_PATH } from './auth/createAuth.ts'
import type { Authenticator } from './auth/createAuth.ts'
import type { Logger } from './logger.ts'
import { healthRoutes } from './routes/health.ts'
import { sessionRoutes } from './routes/session.ts'
import { safeErrorMessage } from './safeErrorMessage.ts'
import type { DatabaseProbe } from './services/health.ts'
import type { SessionAccessRules } from './services/session.ts'
import { serveWebBundle } from './webBundle.ts'

/** How long /healthz gives the database before reporting it unavailable. */
export const HEALTH_TIMEOUT_MS = 2_000

export interface AppDependencies {
  readonly logger: Logger
  readonly probe: DatabaseProbe
  /** Sign-in. Owns every path under AUTH_BASE_PATH. */
  readonly auth: Authenticator
  /** Who may keep a session: checked on every session read. */
  readonly sessionAccess: SessionAccessRules
  /** Directory of the built UI to serve, or null to serve the API only (development, tests). */
  readonly webDirectory: string | null
}

/**
 * Builds the HTTP app. Routes are thin adapters over `services/`; anything that
 * touches the outside world arrives in `dependencies`.
 */
export function createApp(dependencies: AppDependencies): Hono {
  const app = new Hono()

  app.onError((error, c) => {
    dependencies.logger.error('unhandled request error', {
      method: c.req.method,
      path: c.req.path,
      // Never the raw message: a failed query's message holds its parameters.
      error: safeErrorMessage(error),
    })
    return c.json({ error: 'internal_error' }, 500)
  })

  app.route('/', healthRoutes({ probe: dependencies.probe, logger: dependencies.logger, timeoutMs: HEALTH_TIMEOUT_MS }))
  app.route('/', sessionRoutes({ auth: dependencies.auth, access: dependencies.sessionAccess, logger: dependencies.logger }))
  // Better Auth routes its own paths: sign-in, the Google callback, sign-out.
  app.on(['GET', 'POST'], `${AUTH_BASE_PATH}/*`, (c) => dependencies.auth.handle(c.req.raw))

  if (dependencies.webDirectory === null) {
    app.notFound((c) => c.json({ error: 'not_found' }, 404))
  } else {
    serveWebBundle(app, dependencies.webDirectory)
  }

  return app
}
