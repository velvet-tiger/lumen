import type { Database } from '../db/connection.ts'
import { deleteUnusedOAuthClientsBefore } from '../db/oauthClientWrites.ts'
import type { Logger } from '../logger.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Deletes OAuth clients that registered but were never approved, once they
 * are 30 days old (VEL-550, ADR-0019). Open registration needs no sign-in, so
 * this keeps the table to clients people actually use. A client that comes
 * back registers again; a CIMD client is fetched again.
 *
 * Safe to run again: it deletes by age and use only, and a second run finds less.
 */

export const OAUTH_CLIENT_PURGE_JOB = 'oauth.client_purge'

/** How long an unused client is kept. */
export const UNUSED_OAUTH_CLIENT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

/** Every day at 03:41, away from the top of the hour and the idempotency purge. */
const OAUTH_CLIENT_PURGE_SCHEDULE = '41 3 * * *'

export interface OAuthClientPurgeDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Deletes every unused client older than 30 days at `now`. Gives back how many went. */
export async function purgeUnusedOAuthClients(dependencies: OAuthClientPurgeDependencies): Promise<number> {
  const deleted = await deleteUnusedOAuthClientsBefore(dependencies.db, new Date(dependencies.now().getTime() - UNUSED_OAUTH_CLIENT_LIFETIME_MS))

  dependencies.logger.info('unused oauth clients purged', { deleted })
  return deleted
}

export function oauthClientPurgeJob(dependencies: OAuthClientPurgeDependencies): JobDefinition<object> {
  return {
    name: OAUTH_CLIENT_PURGE_JOB,
    schedule: OAUTH_CLIENT_PURGE_SCHEDULE,
    handle: async () => {
      await purgeUnusedOAuthClients(dependencies)
    },
  }
}
