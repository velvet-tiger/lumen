import { Hono } from 'hono'

import { checkHealth } from '../services/health.ts'
import type { HealthDependencies } from '../services/health.ts'

export const HEALTH_PATH = '/healthz'

/** GET /healthz: 200 when everything answers, 503 otherwise. For load balancers and uptime checks. */
export function healthRoutes(dependencies: HealthDependencies): Hono {
  const routes = new Hono()

  routes.get(HEALTH_PATH, async (c) => {
    const report = await checkHealth(dependencies)
    c.header('Cache-Control', 'no-store')
    return c.json(report, report.status === 'ok' ? 200 : 503)
  })

  return routes
}
