import { z } from 'zod'

import { WORKSPACE_ROLES } from './db/schema/workspaces.ts'

/**
 * The one check on a workspace role, shared by routes, services and the
 * command line. Owner, editor or viewer (plan §3), exactly one per membership.
 *
 * The database refuses any other value too (`workspace_member_role_check`),
 * because Better Auth's organization plugin would accept its own default roles
 * (ADR-0003). This schema gives the caller a clear answer before that.
 */
export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES)

export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>
