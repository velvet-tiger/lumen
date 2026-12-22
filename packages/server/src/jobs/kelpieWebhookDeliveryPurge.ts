import type { Database } from '../db/connection.ts'
import { deleteKelpieWebhookDeliveriesBefore } from '../db/kelpieWebhookDeliveryWrites.ts'
import type { Logger } from '../logger.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Deletes the record of Kelpie webhook deliveries Kelpie can no longer send
 * again (VEL-562, ADR-0028). Kelpie retries for about four minutes, and Lumen
 * refuses a delivery more than five minutes old, so a row older than an hour
 * stops no repeat. This job keeps the table small.
 *
 * Safe to run again: it deletes by age only, and a second run finds less.
 */

export const KELPIE_WEBHOOK_DELIVERY_PURGE_JOB = 'kelpie.webhook_delivery_purge'

/** Every hour, at 47 minutes past, away from the other hourly purge. */
const KELPIE_WEBHOOK_DELIVERY_PURGE_SCHEDULE = '47 * * * *'

/** How long a delivery's row is kept. Well past Kelpie's retries and Lumen's five-minute window. */
export const KELPIE_WEBHOOK_DELIVERY_RETENTION_MS = 60 * 60_000

export interface KelpieWebhookDeliveryPurgeDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Deletes every delivery row older than an hour at `now`. Gives back how many went. */
export async function purgeOldKelpieWebhookDeliveries(dependencies: KelpieWebhookDeliveryPurgeDependencies): Promise<number> {
  const deleted = await deleteKelpieWebhookDeliveriesBefore(dependencies.db, new Date(dependencies.now().getTime() - KELPIE_WEBHOOK_DELIVERY_RETENTION_MS))

  dependencies.logger.info('kelpie webhook deliveries purged', { deleted })
  return deleted
}

export function kelpieWebhookDeliveryPurgeJob(dependencies: KelpieWebhookDeliveryPurgeDependencies): JobDefinition<object> {
  return {
    name: KELPIE_WEBHOOK_DELIVERY_PURGE_JOB,
    schedule: KELPIE_WEBHOOK_DELIVERY_PURGE_SCHEDULE,
    handle: async () => {
      await purgeOldKelpieWebhookDeliveries(dependencies)
    },
  }
}
