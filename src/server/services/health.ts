import type { Logger } from '../logger.ts'

/**
 * The health check, as a service. It knows nothing about HTTP, so REST, MCP and
 * the UI can all report the same thing. `routes/health.ts` is the HTTP adapter.
 */

export type ComponentStatus = 'ok' | 'unavailable'

export interface HealthReport {
  readonly status: 'ok' | 'degraded'
  readonly database: ComponentStatus
}

/** Something that throws or rejects when the database cannot answer. */
export interface DatabaseProbe {
  readonly ping: () => Promise<void>
}

export interface HealthDependencies {
  readonly probe: DatabaseProbe
  readonly logger: Logger
  /** How long the database has to answer before it counts as unavailable. */
  readonly timeoutMs: number
}

export class ProbeTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The database did not answer within ${timeoutMs}ms`)
    this.name = 'ProbeTimeoutError'
  }
}

function withTimeout(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProbeTimeoutError(timeoutMs)), timeoutMs)
  })

  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

export async function checkHealth(dependencies: HealthDependencies): Promise<HealthReport> {
  try {
    await withTimeout(dependencies.probe.ping(), dependencies.timeoutMs)
    return { status: 'ok', database: 'ok' }
  } catch (error: unknown) {
    // Any failure to reach the database is what this check reports, whatever
    // its type: refused connection, bad credentials, timeout. The cause is
    // logged here, because the report itself is public and must not leak it.
    const reason = error instanceof Error ? error.message : String(error)
    dependencies.logger.warn('health check: database unavailable', { reason })
    return { status: 'degraded', database: 'unavailable' }
  }
}
