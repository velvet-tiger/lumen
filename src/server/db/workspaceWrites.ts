import { and, eq } from 'drizzle-orm'

import type { Actor } from '../actor.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { DatabaseExecutor } from './connection.ts'
import { workspaceApiKey, workspaceMember } from './schema/index.ts'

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
 * Locks an account's membership in a workspace until the transaction ends,
 * for share, and reads its role. Null when there is none. For a content
 * write that must still be allowed when it commits: a role change or a
 * removal waits until the write is done, and a write that starts after one
 * sees it. Pass the transaction that makes the change.
 */
export async function lockMembershipForShare(
  tx: DatabaseExecutor,
  workspaceId: string,
  accountId: string,
): Promise<WorkspaceRole | null> {
  const [row] = await tx
    .select({ role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, accountId)))
    .for('share')

  // The role CHECK constraint allows only Lumen's roles, so a parse failure is a broken constraint.
  return row === undefined ? null : workspaceRoleSchema.parse(row.role)
}

/**
 * The role an actor holds in a workspace, locked for share until the transaction
 * ends (LIT-36). For a key, the lock is on the key's row, and a revoked key
 * (`enabled` false) holds no role. A key holds a role in its own workspace only.
 */
export async function lockActorForShare(tx: DatabaseExecutor, workspaceId: string, actor: Actor): Promise<WorkspaceRole | null> {
  if (actor.kind === 'account') {
    return lockMembershipForShare(tx, workspaceId, actor.account.id)
  }

  if (actor.key.workspaceId !== workspaceId) {
    return null
  }

  const [row] = await tx
    .select({ role: workspaceApiKey.role })
    .from(workspaceApiKey)
    .where(and(eq(workspaceApiKey.id, actor.key.keyId), eq(workspaceApiKey.workspaceId, workspaceId), eq(workspaceApiKey.enabled, true)))
    .for('share')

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
