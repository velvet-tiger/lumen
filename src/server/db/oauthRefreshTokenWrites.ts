import { and, isNotNull, lt } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { oauthRefreshToken } from './schema/index.ts'

/**
 * Clears the refresh rotation answers whose replay window ended before
 * `cutoff` (VEL-550, ADR-0019). On each rotation the OAuth plugin stores its
 * whole answer, the new access and refresh tokens included, encrypted with
 * the auth secret, on the old refresh token row, so a retry within the
 * window gets the same answer. It never clears it. Lumen keeps tokens only
 * as hashes, so the copy is removed once it can no longer be used.
 *
 * Both columns are set to null. The plugin reads them only through
 * `isWithinRefreshTokenReuseInterval` (`rotatedAt` set and
 * `rotationReplayExpiresAt >= now`), which is already false for these rows,
 * and `getRefreshTokenRotationReplay`, which it calls only inside the window
 * (1.7.28). Reuse after the window still ends the family: that path reads
 * `revoked`, which is left alone. Gives back how many rows changed. Safe to
 * run again.
 */
export async function clearExpiredRefreshReplays(db: DatabaseExecutor, cutoff: Date): Promise<number> {
  const cleared = await db
    .update(oauthRefreshToken)
    .set({ rotationReplayResponse: null, rotationReplayExpiresAt: null })
    .where(and(isNotNull(oauthRefreshToken.rotationReplayResponse), lt(oauthRefreshToken.rotationReplayExpiresAt, cutoff)))

  return cleared.count
}
