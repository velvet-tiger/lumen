import { eq } from 'drizzle-orm'

import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { DatabaseExecutor } from './connection.ts'
import { workspaceMember } from './schema/index.ts'

/**
 * Locks one membership row until the transaction ends, and reads its role.
 * Null when the membership is gone. For a change that must record the role it
 * replaced: no other change to the row can slip in between the read and the
 * write. Pass the transaction that makes the change.
 */
export async function lockMemberRole(tx: DatabaseExecutor, memberId: string): Promise<WorkspaceRole | null> {
  const [row] = await tx.select({ role: workspaceMember.role }).from(workspaceMember).where(eq(workspaceMember.id, memberId)).for('update')

  // The role CHECK constraint allows only Lumen's roles, so a parse failure is a broken constraint.
  return row === undefined ? null : workspaceRoleSchema.parse(row.role)
}

/**
 * The one workspace write Lumen makes itself rather than through the
 * organization plugin: `make member --change-role`. The plugin's role change
 * needs an owner's session, and the command line has none. The role CHECK
 * constraint and the owner trigger (migration 0003) still hold, so this
 * cannot store a foreign role or leave a workspace without an owner. The
 * owner trigger is deferred, so inside a transaction it refuses at commit.
 */
export async function setMemberRole(db: DatabaseExecutor, memberId: string, role: WorkspaceRole): Promise<void> {
  await db.update(workspaceMember).set({ role }).where(eq(workspaceMember.id, memberId))
}
