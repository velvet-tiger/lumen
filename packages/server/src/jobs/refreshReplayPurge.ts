import type { Database } from '../db/connection.ts'
import { clearExpiredRefreshReplays } from '../db/oauthRefreshTokenWrites.ts'
import type { Logger } from '../logger.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Clears the OAuth plugin's stored refresh rotation answers once their
 * 30-second replay window has passed (VEL-550, ADR-0019). While the worker
 * runs, an encrypted copy of a token lives about two and a half minutes: the
 * window, the clock margin below, and up to a minute until the next run.
 * While the worker is down, copies stay until it runs again.
 *
 * Safe to run again: it clears only rows still holding an expired answer.
 */

/**
 * How far past its window end an answer must be before it is cleared. The
 * plugin sets and checks the window on the web process's clock; this job
 * runs on the worker's. The margin keeps a worker clock that runs ahead from
 * clearing an answer the web process still treats as inside its window.
 */
export const REFRESH_REPLAY_CLOCK_MARGIN_MS = 60_000

export const REFRESH_REPLAY_PURGE_JOB = 'oauth.refresh_replay_purge'

/**
 * Every minute: cron's finest step, and pg-boss's (it schedules by cron).
 * The work is one update over the rows still holding an answer, found by a
 * partial index (migration 0028); a rotation writes them and this job
 * removes them, so the set stays small.
 */
const REFRESH_REPLAY_PURGE_SCHEDULE = '* * * * *'

export interface RefreshReplayPurgeDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Clears every stored answer whose window ended more than the clock margin before `now`. Gives back how many. */
export async function purgeExpiredRefreshReplays(dependencies: RefreshReplayPurgeDependencies): Promise<number> {
  const cleared = await clearExpiredRefreshReplays(dependencies.db, new Date(dependencies.now().getTime() - REFRESH_REPLAY_CLOCK_MARGIN_MS))

  dependencies.logger.debug('expired refresh replays cleared', { cleared })
  return cleared
}

export function refreshReplayPurgeJob(dependencies: RefreshReplayPurgeDependencies): JobDefinition<object> {
  return {
    name: REFRESH_REPLAY_PURGE_JOB,
    schedule: REFRESH_REPLAY_PURGE_SCHEDULE,
    handle: async () => {
      await purgeExpiredRefreshReplays(dependencies)
    },
  }
}
