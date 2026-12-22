import { z } from 'zod'

import { KELPIE_PROVIDER_NAME } from '../externalRefs/kelpieProvider.ts'
import type { Logger } from '../logger.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import type { JobDefinition, JobQueueSettings } from './queue.ts'

/**
 * Refreshes the references to one Kelpie item after Kelpie said it changed
 * (VEL-562, ADR-0028). The webhook route queues it in the same transaction as
 * the delivery's row, and answers Kelpie at once. This job does the slow part:
 * one read from Kelpie, then every reference to the item in that workspace
 * gets the new snapshot, or is marked gone when Kelpie no longer has it.
 *
 * Safe to run again: a refresh sets the snapshot Kelpie gives now, and a
 * second run sets it again. When Kelpie cannot answer for a reason that can
 * pass, such as its rate limit or a timeout, the job throws, so pg-boss runs
 * it again later. Any other reason, such as a refused key or a connection that
 * now reaches another Kelpie workspace, would fail every retry the same way,
 * so that job is logged and dropped. So is a workspace whose connection has
 * gone.
 */

export const KELPIE_WEBHOOK_REFRESH_JOB = 'kelpie.webhook_refresh'

/**
 * Five tries over about a quarter of an hour. Kelpie's own limit answers 429
 * for a minute at most, and the nightly reconcile (VEL-563) catches anything
 * still stale after that.
 */
export const KELPIE_WEBHOOK_REFRESH_QUEUE: JobQueueSettings = { retryLimit: 4, retryDelay: 30, retryBackoff: true, expireInSeconds: 120 }

/** What the route queues: which workspace, which item, and the Kelpie workspace it lives in. */
export const kelpieWebhookRefreshDataSchema = z
  .object({
    workspaceId: z.string().min(1).max(200),
    objectType: z.string().min(1).max(50),
    externalId: z.string().min(1).max(200),
    source: z.string().min(1).max(200),
  })
  .strict()

export type KelpieWebhookRefreshData = z.infer<typeof kelpieWebhookRefreshDataSchema>

/**
 * The unavailable reasons a retry can clear: Kelpie's limit, its server
 * errors, and the network. Every other reason needs an owner to act.
 */
export const KELPIE_RETRYABLE_REASONS: ReadonlySet<string> = new Set(['rate_limited', 'kelpie_error', 'timed_out', 'unreachable'])

/** Kelpie could not answer. Thrown so pg-boss retries the job. Carries the provider's code, never a message from Kelpie. */
export class KelpieRefreshUnavailableError extends Error {
  override readonly name = 'KelpieRefreshUnavailableError'
}

export interface KelpieWebhookRefreshDependencies {
  readonly externalRefs: Pick<ExternalRefService, 'refreshItem'>
  readonly logger: Logger
}

/** Runs one refresh. Throws when Kelpie could not answer, so the job is tried again. */
export async function refreshKelpieItem(dependencies: KelpieWebhookRefreshDependencies, data: KelpieWebhookRefreshData): Promise<void> {
  const outcome = await dependencies.externalRefs.refreshItem({ ...data, provider: KELPIE_PROVIDER_NAME })
  const fields = { workspaceId: data.workspaceId, objectType: data.objectType, outcome: outcome.kind }

  switch (outcome.kind) {
    case 'refreshed':
      dependencies.logger.info('kelpie webhook: references refreshed', { ...fields, result: outcome.result, count: outcome.count })
      return
    case 'no_references':
    case 'not_supported':
      dependencies.logger.debug('kelpie webhook: nothing to refresh', fields)
      return
    case 'not_connected':
      // The workspace was disconnected after the delivery. Nothing will refresh until it connects again.
      dependencies.logger.info('kelpie webhook: workspace no longer connected, refresh dropped', fields)
      return
    case 'unavailable':
      if (!KELPIE_RETRYABLE_REASONS.has(outcome.reason)) {
        dependencies.logger.warn('kelpie webhook: refresh dropped, a retry would fail the same way', { ...fields, reason: outcome.reason })
        return
      }

      throw new KelpieRefreshUnavailableError(`Kelpie could not answer a refresh for workspace ${data.workspaceId}: ${outcome.reason}`)
  }
}

export function kelpieWebhookRefreshJob(dependencies: KelpieWebhookRefreshDependencies): JobDefinition<object> {
  return {
    name: KELPIE_WEBHOOK_REFRESH_JOB,
    queue: KELPIE_WEBHOOK_REFRESH_QUEUE,
    handle: async (data) => {
      const parsed = kelpieWebhookRefreshDataSchema.safeParse(data)

      // Only the route queues this job, so data that does not read is a bug. Failing it loudly keeps it in the queue's failed list.
      if (!parsed.success) {
        throw new Error(`A ${KELPIE_WEBHOOK_REFRESH_JOB} job's data does not read: ${parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')}`)
      }

      await refreshKelpieItem(dependencies, parsed.data)
    },
  }
}
