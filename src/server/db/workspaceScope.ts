import { and, eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { WorkspaceRole } from '../workspaceRole.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { Database } from './connection.ts'
import { auditEntry, record, workspace, workspaceInvitation, workspaceMember } from './schema/index.ts'

/**
 * Workspace isolation, in one place (plan §3).
 *
 * A caller's scope is the workspaces they are a member of, with their role in
 * each. Every query on a workspace-owned table takes its workspace condition
 * from `withinScope`, so a row in a workspace the caller cannot reach is never
 * read. Callers answer "not found" for such a workspace, the same as for one
 * that does not exist.
 *
 * Cross-workspace links (plan §5.4, LIT-22) will need a second, narrower
 * check: "may this caller see that a record exists in workspace X". That
 * belongs here too, next to `withinScope`, when links are built.
 */

/**
 * Every table whose rows belong to one workspace. A table with a
 * `workspace_id` column must be listed, or `workspaceScope.test.ts` fails:
 * the type of `withinScope` only accepts tables named here.
 *
 * `audit_entry.workspace_id` is null for platform-level events, such as a
 * sign-in. `withinScope` matches a list of workspace ids, which a null never
 * equals, so those entries are outside every scope. Only a platform admin
 * reads them (services/audit.ts).
 */
export const WORKSPACE_OWNED_TABLES = [workspaceMember, workspaceInvitation, auditEntry, record] as const

export type WorkspaceOwnedTable = (typeof WORKSPACE_OWNED_TABLES)[number]

export interface ScopedWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly role: WorkspaceRole
}

export interface WorkspaceScope {
  readonly accountId: string
  /** In name order. */
  readonly workspaces: readonly ScopedWorkspace[]
}

/** Reads the caller's memberships. Changes nothing. */
export async function loadWorkspaceScope(db: Database, accountId: string): Promise<WorkspaceScope> {
  const rows = await db
    .select({ id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspaceMember.role })
    .from(workspaceMember)
    .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .where(eq(workspaceMember.userId, accountId))
    .orderBy(workspace.name)

  return {
    accountId,
    // The database allows only Lumen's roles, so a parse failure here means
    // the constraint is missing: fail loudly rather than guess a role.
    workspaces: rows.map((row) => ({ ...row, role: workspaceRoleSchema.parse(row.role) })),
  }
}

/** The workspace with this slug, if the caller can reach it. Unreachable and missing look the same. */
export function findReachableWorkspace(scope: WorkspaceScope, slug: string): ScopedWorkspace | null {
  return scope.workspaces.find((candidate) => candidate.slug === slug) ?? null
}

/**
 * The condition that limits a query on a workspace-owned table to the
 * caller's scope, and to one workspace in it when `workspaceId` is given. A
 * workspace outside the scope matches nothing.
 */
export function withinScope(scope: WorkspaceScope, table: WorkspaceOwnedTable, workspaceId?: string): SQL {
  const reachable = scope.workspaces.map((candidate) => candidate.id)

  if (reachable.length === 0 || (workspaceId !== undefined && !reachable.includes(workspaceId))) {
    return sql`false`
  }

  const inScope = inArray(table.workspaceId, reachable)

  return workspaceId === undefined ? inScope : (and(inScope, eq(table.workspaceId, workspaceId)) ?? inScope)
}

/**
 * The Persons in the directory workspace, for a caller in any workspace: the
 * one other exception to membership scope. A member of any workspace sees
 * their names, to choose an owner (plan §3, §5.3). The rest of a Person's
 * record still needs membership of the directory workspace, through
 * `withinScope`. A caller with no membership sees no name.
 */
export function withinDirectoryNames(scope: WorkspaceScope, directorySlug: string): SQL {
  if (scope.workspaces.length === 0) {
    return sql`false`
  }

  return sql`${record.workspaceId} in (select ${workspace.id} from ${workspace} where ${workspace.slug} = ${directorySlug})`
}

/**
 * The one exception to membership scope: a person may see an invitation
 * addressed to them before they are a member, so they can accept it. The
 * address must be normalised. Nobody else's invitations match.
 */
export function invitationAddressedTo(email: string): SQL {
  return eq(workspaceInvitation.email, email)
}
