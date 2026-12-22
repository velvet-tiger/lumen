import { z } from 'zod'

/**
 * Reads /healthz. The UI has no endpoints of its own; it calls the same API
 * an agent or a load balancer would.
 */

const healthReportSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.enum(['ok', 'unavailable']),
})

export type HealthReport = z.infer<typeof healthReportSchema>

/** Resolves with the report on 200 or 503, and rejects on anything else. */
export async function fetchHealth(signal: AbortSignal): Promise<HealthReport> {
  const response = await fetch('/healthz', { signal })

  if (response.status !== 200 && response.status !== 503) {
    throw new Error(`/healthz answered HTTP ${response.status}`)
  }

  const parsed = healthReportSchema.safeParse(await response.json())

  if (!parsed.success) {
    throw new Error('/healthz returned an unexpected body')
  }

  return parsed.data
}
