import type { Database } from '../db/connection.ts'
import { clearExpiredRefreshReplays } from '../db/oauthRefreshTokenWrites.ts'
import type { Logger } from '../logger.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Clears the OAuth plugin's stored refresh rotation answers once their
 * 30-second replay window has passed (LIT-44, ADR-0019), so an encrypted
 * copy of a token lives about a minute and a half at most: the window, plus
 * up to a minute until the next run.
 *
 * Safe to run again: it clears only rows still holding an expired answer.
 */

export const REFRESH_REPLAY_PURGE_JOB = 'oauth.refresh_replay_purge'

/**
 * Every minute: cron's finest step, and pg-boss's (it schedules by cron).
 * The work is one update over the rows still holding an answer, which a
 * rotation writes and this job removes, so the set stays small.
 */
const REFRESH_REPLAY_PURGE_SCHEDULE = '* * * * *'

export interface RefreshReplayPurgeDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Clears every stored answer whose window ended before `now`. Gives back how many. */
export async function purgeExpiredRefreshReplays(dependencies: RefreshReplayPurgeDependencies): Promise<number> {
  const cleared = await clearExpiredRefreshReplays(dependencies.db, dependencies.now())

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
