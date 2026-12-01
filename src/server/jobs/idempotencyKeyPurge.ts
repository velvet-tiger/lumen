import type { Database } from '../db/connection.ts'
import { deleteIdempotencyKeysBefore } from '../db/idempotencyKeyWrites.ts'
import type { Logger } from '../logger.ts'
import { idempotencyKeyExpiredBy } from '../services/idempotency.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Deletes idempotency keys that no longer count (ADR-0018). A key counts for
 * 24 hours; after that a create treats it as unused and overwrites its row,
 * so a row left behind changes nothing. This job keeps the table small.
 *
 * Safe to run again: it deletes by age only, and a second run finds less.
 */

export const IDEMPOTENCY_KEY_PURGE_JOB = 'idempotency.purge'

/** Every hour, at 17 minutes past, away from the top of the hour. */
const IDEMPOTENCY_KEY_PURGE_SCHEDULE = '17 * * * *'

export interface IdempotencyKeyPurgeDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Deletes every key row that has expired at `now`. Gives back how many went. */
export async function purgeExpiredIdempotencyKeys(dependencies: IdempotencyKeyPurgeDependencies): Promise<number> {
  const deleted = await deleteIdempotencyKeysBefore(dependencies.db, idempotencyKeyExpiredBy(dependencies.now()))

  dependencies.logger.info('idempotency keys purged', { deleted })
  return deleted
}

export function idempotencyKeyPurgeJob(dependencies: IdempotencyKeyPurgeDependencies): JobDefinition<object> {
  return {
    name: IDEMPOTENCY_KEY_PURGE_JOB,
    schedule: IDEMPOTENCY_KEY_PURGE_SCHEDULE,
    handle: async () => {
      await purgeExpiredIdempotencyKeys(dependencies)
    },
  }
}
