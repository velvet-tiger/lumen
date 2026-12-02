import { eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { workspace } from './schema/index.ts'
import { serverInstance } from '../../instance/server/settings.ts'

/**
 * Holds the directory workspace's row lock until the transaction ends. Every
 * Person write and every hard delete takes it first, so two of them cannot both
 * pass the manager and email checks, and a delete cannot remove a manager that
 * a write is naming (plan §5.3). A second caller waits for the first to commit.
 * `no key update` leaves foreign-key inserts into the directory workspace free, so other writes
 * there do not wait.
 */
export async function lockPersonDirectory(tx: DatabaseExecutor): Promise<void> {
  await tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.slug, serverInstance.personDirectory.slug)).for('no key update')
}
