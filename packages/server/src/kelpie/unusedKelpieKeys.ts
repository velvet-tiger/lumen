import { count, isNotNull } from 'drizzle-orm'

import type { DatabaseExecutor } from '../db/connection.ts'
import { kelpieConnection } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'

/**
 * Warns when an instance without Kelpie still holds sealed Kelpie keys
 * (VEL-763). No screen or route shows them while Kelpie is off, so the log is
 * the only place that says so. It gives the count, and names no workspace.
 *
 * A check that fails is logged and nothing more: it must not stop start-up.
 */
export async function warnOfUnusedKelpieKeys({ db, logger }: { readonly db: DatabaseExecutor; readonly logger: Logger }): Promise<void> {
  try {
    const [held] = await db.select({ connections: count() }).from(kelpieConnection).where(isNotNull(kelpieConnection.sealedKey))
    const connections = held?.connections ?? 0

    if (connections > 0) {
      logger.warn('kelpie: off, but sealed workspace keys are still held. Turn Kelpie on and disconnect each workspace to delete them', { connections })
    }
  } catch (error: unknown) {
    // Whatever went wrong, the server can serve without this count.
    logger.warn('kelpie: could not count the sealed workspace keys still held', { error: safeErrorMessage(error) })
  }
}
