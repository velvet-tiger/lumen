import type { PgBoss } from 'pg-boss'

import type { Database } from '../db/connection.ts'
import type { Logger } from '../logger.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import { attachmentOrphanSweepJob } from './attachmentOrphanSweep.ts'
import { idempotencyKeyPurgeJob } from './idempotencyKeyPurge.ts'
import { KELPIE_WEBHOOK_DELIVERY_PURGE_JOB, kelpieWebhookDeliveryPurgeJob } from './kelpieWebhookDeliveryPurge.ts'
import { KELPIE_WEBHOOK_REFRESH_JOB, kelpieWebhookRefreshJob } from './kelpieWebhookRefresh.ts'
import { oauthClientPurgeJob } from './oauthClientPurge.ts'
import { refreshReplayPurgeJob } from './refreshReplayPurge.ts'
import { registerJob } from './queue.ts'
import type { JobDefinition, WorkOptions } from './queue.ts'

/** What the jobs use. Built once by the worker. */
export interface JobDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
  /** Where attachment objects live, for the orphan sweep. */
  readonly store: ObjectStore
  /** Refreshes references when Kelpie's webhook says an item changed (VEL-562). Null for an instance without Kelpie, which has none of its jobs. */
  readonly externalRefs: Pick<ExternalRefService, 'refreshItem'> | null
}

const KELPIE_JOB_NAMES: readonly string[] = [KELPIE_WEBHOOK_REFRESH_JOB, KELPIE_WEBHOOK_DELIVERY_PURGE_JOB]

/**
 * Every job the worker processes. Add each definition here and the worker
 * picks it up. The plan also names Kelpie reconcile (VEL-563), reminders
 * (VEL-570) and PDF text extraction (VEL-573).
 */
export function jobDefinitions(dependencies: JobDependencies): readonly JobDefinition<object>[] {
  const { externalRefs } = dependencies

  return [
    idempotencyKeyPurgeJob(dependencies),
    oauthClientPurgeJob(dependencies),
    refreshReplayPurgeJob(dependencies),
    attachmentOrphanSweepJob(dependencies),
    ...(externalRefs === null ? [] : [kelpieWebhookRefreshJob({ ...dependencies, externalRefs }), kelpieWebhookDeliveryPurgeJob(dependencies)]),
  ]
}

/**
 * Starts every job the worker processes, and gives back how many. pg-boss keeps
 * a schedule in the database, so it would go on queuing a job this worker no
 * longer runs. The schedules of an instance that turned Kelpie off are removed.
 */
export async function registerJobs(boss: PgBoss, dependencies: JobDependencies, options: WorkOptions): Promise<number> {
  const definitions = jobDefinitions(dependencies)
  const running = new Set(definitions.map((definition) => definition.name))

  for (const name of KELPIE_JOB_NAMES.filter((candidate) => !running.has(candidate))) {
    await boss.unschedule(name)
  }

  for (const definition of definitions) {
    await registerJob(boss, definition, options)
  }

  return definitions.length
}
