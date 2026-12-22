import { eq } from 'drizzle-orm'

import type { DatabaseExecutor } from '../db/connection.ts'
import { session } from '../db/schema/index.ts'

/**
 * Ends every session of one account by deleting the rows. Better Auth keeps
 * no other copy (no cookie cache, no secondary storage), so the next request
 * with any of those cookies finds no session. Safe to repeat.
 */
export async function revokeAccountSessions(db: DatabaseExecutor, accountId: string): Promise<number> {
  const deleted = await db.delete(session).where(eq(session.userId, accountId)).returning({ id: session.id })

  return deleted.length
}
