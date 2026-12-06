import type { Database } from '../db/connection.ts'
import type { Logger } from '../logger.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import { attachmentOrphanSweepJob } from './attachmentOrphanSweep.ts'
import { idempotencyKeyPurgeJob } from './idempotencyKeyPurge.ts'
import { kelpieWebhookDeliveryPurgeJob } from './kelpieWebhookDeliveryPurge.ts'
import { kelpieWebhookRefreshJob } from './kelpieWebhookRefresh.ts'
import { oauthClientPurgeJob } from './oauthClientPurge.ts'
import { refreshReplayPurgeJob } from './refreshReplayPurge.ts'
import type { JobDefinition } from './queue.ts'

/** What the jobs use. Built once by the worker. */
export interface JobDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
  /** Where attachment objects live, for the orphan sweep. */
  readonly store: ObjectStore
  /** Refreshes references when Kelpie's webhook says an item changed (VEL-562). */
  readonly externalRefs: Pick<ExternalRefService, 'refreshItem'>
}

/**
 * Every job the worker processes. Add each definition here and the worker
 * picks it up. The plan also names Kelpie reconcile (VEL-563), reminders
 * (VEL-570) and PDF text extraction (VEL-573).
 */
export function jobDefinitions(dependencies: JobDependencies): readonly JobDefinition<object>[] {
  return [
    idempotencyKeyPurgeJob(dependencies),
    oauthClientPurgeJob(dependencies),
    refreshReplayPurgeJob(dependencies),
    attachmentOrphanSweepJob(dependencies),
    kelpieWebhookRefreshJob(dependencies),
    kelpieWebhookDeliveryPurgeJob(dependencies),
  ]
}
