import { lt } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { kelpieWebhookDelivery } from './schema/index.ts'

/**
 * Writes to `kelpie_webhook_delivery` (VEL-562, ADR-0028). The webhook path
 * has no caller: Kelpie's signature named the workspace, so each write names
 * it, and none reads another workspace's rows.
 */

/**
 * Records a delivery as accepted. True when it is new, false when the
 * workspace already accepted a delivery with this id, which writes nothing.
 * Runs in the transaction that queues the delivery's job.
 */
export async function insertKelpieWebhookDelivery(tx: DatabaseExecutor, delivery: { readonly workspaceId: string; readonly deliveryId: string; readonly receivedAt: Date }): Promise<boolean> {
  const inserted = await tx
    .insert(kelpieWebhookDelivery)
    .values(delivery)
    .onConflictDoNothing({ target: [kelpieWebhookDelivery.workspaceId, kelpieWebhookDelivery.deliveryId] })
    .returning({ deliveryId: kelpieWebhookDelivery.deliveryId })

  return inserted.length === 1
}

/** Deletes every delivery received before `cutoff`, in every workspace. Gives back how many went. For the purge job. */
export async function deleteKelpieWebhookDeliveriesBefore(db: DatabaseExecutor, cutoff: Date): Promise<number> {
  // The driver's row count, so no row comes back to be counted.
  const deleted = await db.delete(kelpieWebhookDelivery).where(lt(kelpieWebhookDelivery.receivedAt, cutoff))

  return deleted.count
}
