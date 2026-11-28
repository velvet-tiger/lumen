import { eq } from 'drizzle-orm'

import type { WorkspaceRole } from '../workspaceRole.ts'
import type { DatabaseExecutor } from './connection.ts'
import { workspaceMember } from './schema/index.ts'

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
