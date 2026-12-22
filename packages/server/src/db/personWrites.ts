import { eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { workspace } from './schema/index.ts'

/**
 * Holds this workspace's row lock until the transaction ends. Every Person
 * write and every hard delete takes it for the record's own workspace first,
 * so two of them cannot both pass the manager and email checks, and a delete
 * cannot remove a manager that a write is naming (plan §5.3, ADR-0031). A
 * manager and an email are checked within one workspace, so one workspace's
 * lock is enough. A second caller waits for the first to commit.
 * `no key update` leaves foreign-key inserts into the workspace free, so
 * other writes there do not wait.
 */
export async function lockPersonWorkspace(tx: DatabaseExecutor, workspaceId: string): Promise<void> {
  await tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, workspaceId)).for('no key update')
}
