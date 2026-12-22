import { eq } from 'drizzle-orm'

import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import type { Database } from '../db/connection.ts'
import { insertKelpieWebhookDelivery } from '../db/kelpieWebhookDeliveryWrites.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import { KELPIE_PROVIDER_DECLARATION } from '../externalRefs/kelpieProvider.ts'
import { KELPIE_WEBHOOK_REFRESH_JOB } from '../jobs/kelpieWebhookRefresh.ts'
import type { KelpieWebhookRefreshData } from '../jobs/kelpieWebhookRefresh.ts'
import type { JobSender } from '../jobs/jobSender.ts'
import { deliveryIsTimely, parseDelivery, signatureMatches } from '../kelpie/webhookSignature.ts'
import type { KelpieDelivery } from '../kelpie/webhookSignature.ts'
import type { Logger } from '../logger.ts'
import { isStorableId } from '../records/textRules.ts'
import { kelpieWebhookSecretContext } from './kelpieConnections.ts'

/**
 * Receiving Kelpie webhook deliveries (VEL-562, ADR-0028). Knows nothing
 * about HTTP: the route hands it the workspace id from the path, the raw body
 * and the signature header.
 *
 * There is no caller. The delivery's signature, under the secret Lumen sealed
 * when it registered the webhook, is the credential. So the connection is
 * read by the workspace id in the path, and nothing else is read.
 *
 * The order follows Kelpie's guide: verify the raw body, parse it, refuse a
 * delivery outside the time window, then dedupe on the body's id. A body
 * naming another Kelpie workspace than the connection reaches is refused.
 *
 * An accepted delivery about a kind of item Lumen points at queues one
 * refresh job, in the same transaction as the delivery's row, and returns at
 * once. The job reads Kelpie; this never does, so Kelpie gets its answer well
 * inside its ten seconds. A repeat finds the row and queues nothing. Any other
 * event, such as a form submission or a change to a Kelpie person, is accepted
 * and dropped, so Kelpie does not retry it.
 */

export type KelpieDeliveryRefusal =
  /** No such workspace, or it holds no registered webhook. */
  | 'not_found'
  /** No signature value matches the body under the workspace's secret, or there is none. */
  | 'bad_signature'
  /** The body is not a Kelpie delivery. */
  | 'malformed'
  /** The delivery was made too long ago, or too far ahead of Lumen's clock. */
  | 'stale'
  /** The delivery is about another Kelpie workspace than the connection reaches. */
  | 'wrong_workspace'

export type KelpieDeliveryOutcome =
  /** `queued` is true when a refresh job was queued. `repeat` is true when the workspace had already accepted this delivery. */
  | { readonly kind: 'accepted'; readonly queued: boolean; readonly repeat: boolean }
  | { readonly kind: 'refused'; readonly refusal: KelpieDeliveryRefusal }

/** One delivery as it arrived. */
export interface KelpieDeliveryRequest {
  /** The Lumen workspace id from the path. */
  readonly workspaceId: string
  /** The body exactly as received: the signature covers these bytes. */
  readonly rawBody: Uint8Array
  /** The `Kelpie-Signature` header, or null when there is none. */
  readonly signature: string | null
}

export interface KelpieWebhookService {
  readonly receive: (request: KelpieDeliveryRequest) => Promise<KelpieDeliveryOutcome>
}

export interface KelpieWebhookServiceDependencies {
  readonly db: Database
  readonly cipher: SecretCipher
  /** Queues the refresh job inside the delivery's transaction. */
  readonly jobs: JobSender
  readonly logger: Logger
  readonly now: () => Date
}

/** The kinds of Kelpie item Lumen points at. A change to any other kind refreshes nothing. */
const REFRESHABLE_OBJECT_TYPES: ReadonlySet<string> = new Set(KELPIE_PROVIDER_DECLARATION.objectTypes.map((objectType) => objectType.name))

function refused(refusal: KelpieDeliveryRefusal): KelpieDeliveryOutcome {
  return { kind: 'refused', refusal }
}

export function createKelpieWebhookService(dependencies: KelpieWebhookServiceDependencies): KelpieWebhookService {
  return { receive: (request) => receive(dependencies, request) }
}

/** What the route needs of a workspace's connection to verify a delivery. */
interface Verifier {
  readonly secret: string
  /** The Kelpie workspace the connection reaches. A delivery must name it. */
  readonly kelpieWorkspaceId: string
}

async function receive(dependencies: KelpieWebhookServiceDependencies, request: KelpieDeliveryRequest): Promise<KelpieDeliveryOutcome> {
  const verifier = await verifierFor(dependencies, request.workspaceId)

  if (verifier === null) {
    return refused('not_found')
  }

  if (!signatureMatches(request.rawBody, request.signature, verifier.secret)) {
    dependencies.logger.info('kelpie webhook: signature refused', { workspaceId: request.workspaceId, signed: request.signature !== null })
    return refused('bad_signature')
  }

  const delivery = parseDelivery(request.rawBody)

  if (delivery === null) {
    return refused('malformed')
  }

  const refusal = refusalOf(delivery, verifier, dependencies.now())

  if (refusal !== null) {
    dependencies.logger.info('kelpie webhook: delivery refused', { workspaceId: request.workspaceId, deliveryId: delivery.id, refusal })
    return refused(refusal)
  }

  return accept(dependencies, request.workspaceId, delivery, verifier)
}

/** Why a verified delivery is refused, or null to accept it. Pure. */
function refusalOf(delivery: KelpieDelivery, verifier: Verifier, now: Date): KelpieDeliveryRefusal | null {
  if (!deliveryIsTimely(delivery, now)) {
    return 'stale'
  }

  return delivery.kelpieWorkspaceId === verifier.kelpieWorkspaceId ? null : 'wrong_workspace'
}

/**
 * The secret and Kelpie workspace of the workspace's registered webhook, or
 * null when there is none to verify with. Reads one row by the workspace id
 * in the path: the delivery has no caller, so there is no scope.
 */
async function verifierFor(dependencies: KelpieWebhookServiceDependencies, workspaceId: string): Promise<Verifier | null> {
  if (!isStorableId(workspaceId)) {
    return null
  }

  const [row] = await dependencies.db
    .select({ webhookStatus: kelpieConnection.webhookStatus, sealedWebhookSecret: kelpieConnection.sealedWebhookSecret, kelpieWorkspaceId: kelpieConnection.kelpieWorkspaceId })
    .from(kelpieConnection)
    .where(eq(kelpieConnection.workspaceId, workspaceId))

  if (row === undefined || row.webhookStatus !== 'registered' || row.sealedWebhookSecret === null || row.kelpieWorkspaceId === null) {
    return null
  }

  try {
    return { secret: dependencies.cipher.open(row.sealedWebhookSecret, kelpieWebhookSecretContext(workspaceId)), kelpieWorkspaceId: row.kelpieWorkspaceId }
  } catch (error: unknown) {
    // A secret that will not open cannot verify anything. If SECRET_ENCRYPTION_KEY changed, the saved Kelpie key will not open either, so checks fail `key_unreadable` and the owner must connect again with the key. If only this secret is unreadable, the next working check registers a new webhook.
    if (error instanceof SecretOpenError) {
      dependencies.logger.warn('kelpie webhook: the sealed secret will not open', { workspaceId })
      return null
    }

    throw error
  }
}

/** Records the delivery and queues its refresh, in one transaction. A repeat writes and queues nothing. */
async function accept(dependencies: KelpieWebhookServiceDependencies, workspaceId: string, delivery: KelpieDelivery, verifier: Verifier): Promise<KelpieDeliveryOutcome> {
  const record = delivery.record
  const fields = { workspaceId, deliveryId: delivery.id, event: delivery.event, objectType: record?.objectType ?? null }

  if (record === null || !REFRESHABLE_OBJECT_TYPES.has(record.objectType)) {
    dependencies.logger.info('kelpie webhook: delivery accepted, nothing to refresh', fields)
    return { kind: 'accepted', queued: false, repeat: false }
  }

  const job: KelpieWebhookRefreshData = { workspaceId, objectType: record.objectType, externalId: record.recordId, source: verifier.kelpieWorkspaceId }
  const queued = await dependencies.db.transaction(async (tx) => {
    const isNew = await insertKelpieWebhookDelivery(tx, { workspaceId, deliveryId: delivery.id, receivedAt: dependencies.now() })

    if (isNew) {
      await dependencies.jobs.send(tx, KELPIE_WEBHOOK_REFRESH_JOB, job)
    }

    return isNew
  })

  dependencies.logger.info('kelpie webhook: delivery accepted', { ...fields, queued, repeat: !queued })

  return { kind: 'accepted', queued, repeat: !queued }
}
