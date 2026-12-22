import { and, eq, isNull } from 'drizzle-orm'

import type { Actor } from '../actor.ts'
import { z } from 'zod'

import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { DatabaseExecutor } from './connection.ts'
import { API_KEY_ROLES, apiKeyTable, oauthConnection, oauthConnectionWorkspace, workspaceMember } from './schema/index.ts'
import type { OAuthAccessLevel } from './schema/index.ts'
import { oauthRoleCeiling, roleWithinKey } from './workspaceScope.ts'

const apiKeyRoleSchema = z.enum(API_KEY_ROLES)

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
 * ends (VEL-542, ADR-0015). For a key, its row is locked first and then its person's
 * membership, so a revoke, a removal or a demotion waits for the write. A key
 * that is disabled, or whose person is not in the workspace, holds no role.
 * An OAuth grant locks its connection and the workspace's place on it the
 * same way (ADR-0019): a revoke or a re-approval waits for the write.
 */
export async function lockActorForShare(tx: DatabaseExecutor, workspaceId: string, actor: Actor): Promise<WorkspaceRole | null> {
  if (actor.kind === 'account') {
    return lockMembershipForShare(tx, workspaceId, actor.account.id)
  }

  if (actor.kind === 'oauth_grant') {
    return lockGrantForShare(tx, workspaceId, actor.grant)
  }

  const [keyRow] = await tx
    .select({ role: apiKeyTable.role })
    .from(apiKeyTable)
    .where(and(eq(apiKeyTable.id, actor.key.keyId), eq(apiKeyTable.accountId, actor.key.accountId), eq(apiKeyTable.enabled, true)))
    .for('share')

  if (keyRow === undefined || keyRow.role === null) {
    return null
  }

  const memberRole = await lockMembershipForShare(tx, workspaceId, actor.key.accountId)

  return memberRole === null ? null : roleWithinKey(memberRole, apiKeyRoleSchema.parse(keyRow.role))
}

async function lockGrantForShare(
  tx: DatabaseExecutor,
  workspaceId: string,
  grant: { readonly connectionId: string; readonly accountId: string; readonly access: OAuthAccessLevel },
): Promise<WorkspaceRole | null> {
  const [connectionRow] = await tx
    .select({ id: oauthConnection.id })
    .from(oauthConnection)
    .where(and(eq(oauthConnection.id, grant.connectionId), eq(oauthConnection.accountId, grant.accountId), isNull(oauthConnection.revokedAt)))
    .for('share')

  if (connectionRow === undefined) {
    return null
  }

  const [ticked] = await tx
    .select({ workspaceId: oauthConnectionWorkspace.workspaceId })
    .from(oauthConnectionWorkspace)
    .where(and(eq(oauthConnectionWorkspace.connectionId, grant.connectionId), eq(oauthConnectionWorkspace.workspaceId, workspaceId)))
    .for('share')

  if (ticked === undefined) {
    return null
  }

  const memberRole = await lockMembershipForShare(tx, workspaceId, grant.accountId)

  return memberRole === null ? null : roleWithinKey(memberRole, oauthRoleCeiling(grant.access))
}

/**
 * The one workspace write Lumen makes itself rather than through the
 * organization plugin: `lumen member --change-role`. The plugin's role change
 * needs an owner's session, and the command line has none. The role CHECK
 * constraint and the owner trigger (migration 0003) still hold, so this
 * cannot store a foreign role or leave a workspace without an owner. The
 * owner trigger is deferred, so inside a transaction it refuses at commit.
 */
export async function setMemberRole(db: DatabaseExecutor, memberId: string, role: WorkspaceRole): Promise<void> {
  await db.update(workspaceMember).set({ role }).where(eq(workspaceMember.id, memberId))
}
