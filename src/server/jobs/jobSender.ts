import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import type { PgBoss } from 'pg-boss'

import type { DatabaseExecutor } from '../db/connection.ts'

/**
 * Queues a background job from the web service, inside the caller's own
 * transaction (VEL-562, ADR-0028). The job's row is written through the same
 * transaction as the caller's other writes, so the two commit or roll back
 * together: no job without its row, and no row without its job.
 */
export interface JobSender {
  /** Queues one job on `name` in `tx`. The queue must exist. */
  readonly send: (tx: DatabaseExecutor, name: string, data: object) => Promise<void>
}

/**
 * A sender over pg-boss. pg-boss takes a `db` per send and runs its insert
 * through it. `fromDrizzle`, pg-boss's own adapter, runs it on `tx` with
 * bound parameters (pg-boss 12, `adapters/drizzle.ts`).
 */
export function pgBossJobSender(boss: PgBoss): JobSender {
  return {
    send: async (tx, name, data) => {
      const id = await boss.send(name, data, { db: fromDrizzle(tx, sql) })

      // pg-boss answers null only for a job a singleton or throttle option held back. Lumen sets neither.
      if (id === null) {
        throw new Error(`pg-boss did not queue a job on ${name}`)
      }
    },
  }
}
