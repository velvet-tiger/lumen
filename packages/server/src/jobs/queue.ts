import { PgBoss } from 'pg-boss'
import type { Job, QueueOptions } from 'pg-boss'

import type { Logger } from '../logger.ts'

/**
 * Background jobs on pg-boss, which keeps its queue in Postgres, so Lumen
 * needs no Redis.
 *
 * The web service enqueues; the worker process (`worker.ts`) registers each
 * job definition and processes it. Handlers must be safe to re-run: pg-boss
 * retries a job whose handler throws, and a crash mid-job runs it again.
 */

export interface JobDefinition<Data extends object> {
  /** The queue name. Lowercase words separated by dots, for example `kelpie.reconcile`. */
  readonly name: string
  readonly handle: (data: Data, job: Job<Data>) => Promise<void>
  /** A cron expression, in UTC, for a job pg-boss sends on a schedule. Left out: only when something sends it. */
  readonly schedule?: string
  /** Retry and expiry settings for the queue. Left out: pg-boss's defaults. */
  readonly queue?: JobQueueSettings
}

/** The queue settings a definition may set. Each one pg-boss can also change on an existing queue. */
export type JobQueueSettings = Pick<QueueOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff' | 'expireInSeconds'>

export interface JobQueueOptions {
  readonly databaseUrl: string
  readonly logger: Logger
  /** Run pg-boss maintenance and scheduling in this process. True for the worker. */
  readonly maintenance: boolean
}

/** pg-boss could not start. Usually its schema is missing because migrations have not run. */
export class JobQueueStartError extends Error {
  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    super(`Could not start the job queue: ${reason}. If the schema is missing, run \`make migrate\`.`, { cause })
    this.name = 'JobQueueStartError'
  }
}

/** Starts pg-boss against the database. Its schema must already exist (`npm run migrate`). */
export async function startJobQueue(options: JobQueueOptions): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: options.databaseUrl,
    migrate: false,
    supervise: options.maintenance,
    schedule: options.maintenance,
  })

  boss.on('error', (error: Error) => {
    options.logger.error('job queue error', { error: error.message })
  })

  try {
    await boss.start()
  } catch (error: unknown) {
    // pg-boss throws plain Errors, so there is no narrower type to catch. Every
    // start failure is fatal to the caller; this only adds what to do about it.
    // A failed start leaves pg-boss's connection pool open, and stop() is what
    // closes it.
    await boss.stop({ graceful: false, close: true })
    throw new JobQueueStartError(error)
  }

  return boss
}

/**
 * Creates the queue if it is missing, and sets its options. Safe to run again.
 * The web service runs it too, for a queue it sends to, so a send never waits
 * on the worker having started once.
 */
export async function ensureQueue(boss: PgBoss, name: string, options: JobQueueSettings | undefined): Promise<void> {
  await boss.createQueue(name, options)

  // createQueue leaves an existing queue's options alone, so a changed setting needs the update.
  if (options !== undefined) {
    await boss.updateQueue(name, options)
  }
}

export interface WorkOptions {
  /** How often an idle worker polls. pg-boss's minimum is 0.5 seconds. */
  readonly pollingIntervalSeconds: number
}

/**
 * Creates the queue if it is missing, schedules it when the definition says
 * so, and starts processing its jobs one at a time. Scheduling again replaces
 * the schedule, so a restarted worker changes nothing.
 */
export async function registerJob<Data extends object>(
  boss: PgBoss,
  definition: JobDefinition<Data>,
  options: WorkOptions,
): Promise<void> {
  await ensureQueue(boss, definition.name, definition.queue)

  if (definition.schedule !== undefined) {
    await boss.schedule(definition.name, definition.schedule)
  }

  await boss.work<Data>(
    definition.name,
    { batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async (jobs) => {
      for (const job of jobs) {
        await definition.handle(job.data, job)
      }
    },
  )
}
