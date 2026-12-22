import type { PgBoss } from 'pg-boss'

import type { SecretCipher } from '../crypto/secretCipher.ts'
import type { Database } from '../db/connection.ts'
import { createKelpieContactsCache, createKelpieProvider } from '../externalRefs/kelpieProvider.ts'
import type { ExternalRefProvider } from '../externalRefs/provider.ts'
import { pgBossJobSender } from '../jobs/jobSender.ts'
import { KELPIE_WEBHOOK_REFRESH_JOB, KELPIE_WEBHOOK_REFRESH_QUEUE } from '../jobs/kelpieWebhookRefresh.ts'
import { ensureQueue } from '../jobs/queue.ts'
import type { Logger } from '../logger.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { createKelpieConnectionService } from '../services/kelpieConnections.ts'
import type { KelpieConnectionService } from '../services/kelpieConnections.ts'
import { createKelpieMembersCache, createKelpieMemberService } from '../services/kelpieMembers.ts'
import type { KelpieMemberService } from '../services/kelpieMembers.ts'
import { createKelpieWebhookService } from '../services/kelpieWebhooks.ts'
import type { KelpieWebhookService } from '../services/kelpieWebhooks.ts'
import { createKelpieClient, KELPIE_CHECK_TIMEOUT_MS } from './kelpieClient.ts'
import type { KelpieClient } from './kelpieClient.ts'
import { createSearchBudget, KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, KELPIE_SEARCHES_PER_MINUTE } from './searchBudget.ts'

/**
 * Everything the web service runs for Kelpie. None of it starts for an
 * instance that does not list `KELPIE_PROVIDER` (VEL-763).
 */

/** The services behind Kelpie's own routes. They come together or not at all. */
export interface KelpieServices {
  /** A workspace's Kelpie Cloud connection, for owners (VEL-556, ADR-0024). Session cookie only. */
  readonly kelpie: KelpieConnectionService
  /** Persons matched to the members of each connected Kelpie workspace, read live (VEL-561). */
  readonly kelpieMembers: KelpieMemberService
  /** Signed deliveries from Lumen's webhook in Kelpie, which queue reference refreshes (VEL-562, ADR-0028). No session: the signature is the credential. */
  readonly kelpieWebhooks: KelpieWebhookService
}

/** What the app gets when the instance has no Kelpie. */
export const NO_KELPIE_SERVICES = { kelpie: null, kelpieMembers: null, kelpieWebhooks: null } as const

export interface RunningKelpie {
  readonly provider: ExternalRefProvider
  readonly services: KelpieServices
}

/** A monotonic clock, as for the request limits: a wall-clock jump cannot hold a search budget or a cache entry in the future. */
const monotonicNow = (): number => performance.timeOrigin + performance.now()

/** The Kelpie provider with its search budget and contacts cache, both held in memory only. The worker builds one too, for the webhook refresh. */
export function kelpieProviderFor(dependencies: { readonly db: Database; readonly cipher: SecretCipher; readonly client: KelpieClient; readonly logger: Logger }): ExternalRefProvider {
  return createKelpieProvider({
    ...dependencies,
    searchBudget: createSearchBudget({ perWindow: KELPIE_SEARCHES_PER_MINUTE, perCallerPerWindow: KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, now: monotonicNow }),
    contactsCache: createKelpieContactsCache(monotonicNow),
  })
}

export function kelpieClientForServer(): KelpieClient {
  return createKelpieClient({ fetch, timeoutMs: KELPIE_CHECK_TIMEOUT_MS })
}

export async function startKelpie({
  jobs,
  publicOrigin,
  registry,
  now,
  ...shared
}: {
  readonly db: Database
  /** Started for sending only. The caller stops it. */
  readonly jobs: PgBoss
  readonly cipher: SecretCipher
  readonly logger: Logger
  readonly now: () => Date
  readonly publicOrigin: string
  readonly registry: RecordTypeRegistry
}): Promise<RunningKelpie> {
  const client = kelpieClientForServer()
  await ensureQueue(jobs, KELPIE_WEBHOOK_REFRESH_JOB, KELPIE_WEBHOOK_REFRESH_QUEUE)

  return {
    provider: kelpieProviderFor({ ...shared, client }),
    services: {
      kelpie: createKelpieConnectionService({ ...shared, client, now, publicOrigin }),
      kelpieWebhooks: createKelpieWebhookService({ ...shared, jobs: pgBossJobSender(jobs), now }),
      kelpieMembers: createKelpieMemberService({ ...shared, registry, client, membersCache: createKelpieMembersCache(monotonicNow) }),
    },
  }
}
