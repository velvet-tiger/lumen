import { listNamedStorageKeys } from '../db/attachmentReads.ts'
import type { Database } from '../db/connection.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { ATTACHMENT_KEY_PREFIX } from '../services/attachments.ts'
import type { ObjectStore, StoredObjectSummary } from '../storage/objectStore.ts'
import type { JobDefinition } from './queue.ts'

/**
 * Deletes attachment objects that no `attachment` row names (ADR-0023). They
 * come from three places: a record's hard delete, which removes its rows by
 * cascade and leaves the objects; a delete whose object removal failed after
 * the row went; and an upload whose clean-up failed after its transaction
 * refused or threw.
 *
 * An upload writes its object before its row, so a young object with no row
 * may be an upload still in flight. The sweep leaves every object younger
 * than ATTACHMENT_ORPHAN_GRACE_MS alone.
 *
 * Safe to run again: a second run finds nothing more to delete. An object
 * whose delete fails is logged and tried on the next run; the rest go ahead.
 */

export const ATTACHMENT_ORPHAN_SWEEP_JOB = 'attachment.orphan_sweep'

/** Daily at 04:23 UTC, away from the other jobs. */
const ATTACHMENT_ORPHAN_SWEEP_SCHEDULE = '23 4 * * *'

/** How old an object with no row must be before the sweep deletes it: one hour, far past any upload. */
export const ATTACHMENT_ORPHAN_GRACE_MS = 60 * 60 * 1000

/** How many listed keys the sweep checks against the table at once. */
const SWEEP_BATCH_SIZE = 500

export interface AttachmentOrphanSweepDependencies {
  readonly db: Database
  readonly store: ObjectStore
  readonly logger: Logger
  readonly now: () => Date
}

export interface SweepResult {
  readonly checked: number
  readonly deleted: number
  readonly failed: number
}

/** Deletes the objects in `batch` that no row names. Gives back how many went and how many failed. */
async function sweepBatch(dependencies: AttachmentOrphanSweepDependencies, batch: readonly StoredObjectSummary[]): Promise<{ readonly deleted: number; readonly failed: number }> {
  const named = await listNamedStorageKeys(dependencies.db, batch.map((object) => object.key))
  let deleted = 0
  let failed = 0

  for (const object of batch) {
    if (named.has(object.key)) {
      continue
    }

    try {
      await dependencies.store.delete(object.key)
      deleted += 1
    } catch (error: unknown) {
      // The store's errors share no type. One failure must not stop the rest; the next run tries again.
      failed += 1
      dependencies.logger.error('attachment orphan not deleted', { key: object.key, error: safeErrorMessage(error) })
    }
  }

  return { deleted, failed }
}

/** Lists every attachment object and deletes those past the grace period that no row names. */
export async function sweepAttachmentOrphans(dependencies: AttachmentOrphanSweepDependencies): Promise<SweepResult> {
  const cutoff = dependencies.now().getTime() - ATTACHMENT_ORPHAN_GRACE_MS
  let batch: StoredObjectSummary[] = []
  let checked = 0
  let deleted = 0
  let failed = 0

  const flush = async () => {
    const result = await sweepBatch(dependencies, batch)

    deleted += result.deleted
    failed += result.failed
    batch = []
  }

  for await (const object of dependencies.store.list(ATTACHMENT_KEY_PREFIX)) {
    if (object.lastModified.getTime() > cutoff) {
      continue
    }

    checked += 1
    batch.push(object)

    if (batch.length >= SWEEP_BATCH_SIZE) {
      await flush()
    }
  }

  await flush()
  dependencies.logger.info('attachment orphans swept', { checked, deleted, failed })
  return { checked, deleted, failed }
}

export function attachmentOrphanSweepJob(dependencies: AttachmentOrphanSweepDependencies): JobDefinition<object> {
  return {
    name: ATTACHMENT_ORPHAN_SWEEP_JOB,
    schedule: ATTACHMENT_ORPHAN_SWEEP_SCHEDULE,
    handle: async () => {
      await sweepAttachmentOrphans(dependencies)
    },
  }
}
