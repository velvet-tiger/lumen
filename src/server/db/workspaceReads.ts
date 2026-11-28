import { and, asc, count, eq, gt, lte } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'

import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { Database } from './connection.ts'
import { user, WORKSPACE_INVITATION_STATUSES, workspace, workspaceInvitation, workspaceMember } from './schema/index.ts'
import { invitationAddressedTo, withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the workspace tables. Every one takes its workspace condition from
 * the scope module, so none can return a row outside the caller's reach.
 * Nothing here writes: changes go through the organization plugin.
 */

export interface MemberRow {
  readonly memberId: string
  readonly accountId: string
  readonly name: string
  readonly email: string
  readonly role: WorkspaceRole
  readonly joinedAt: Date
}

const memberColumns = {
  memberId: workspaceMember.id,
  accountId: workspaceMember.userId,
  name: user.name,
  email: user.email,
  role: workspaceMember.role,
  joinedAt: workspaceMember.createdAt,
}

async function selectMembers(db: Database, where: SQL | undefined): Promise<readonly MemberRow[]> {
  const rows = await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(where)
    .orderBy(asc(user.email))

  return rows.map((row) => ({ ...row, role: workspaceRoleSchema.parse(row.role) }))
}

export function listMembers(db: Database, scope: WorkspaceScope, workspaceId: string): Promise<readonly MemberRow[]> {
  return selectMembers(db, withinScope(scope, workspaceMember, workspaceId))
}

export async function findMember(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  query: { readonly accountId: string } | { readonly email: string },
): Promise<MemberRow | null> {
  const match = 'accountId' in query ? eq(workspaceMember.userId, query.accountId) : eq(user.email, query.email)
  const [member] = await selectMembers(db, and(withinScope(scope, workspaceMember, workspaceId), match))

  return member ?? null
}

export async function countOwners(db: Database, scope: WorkspaceScope, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ owners: count() })
    .from(workspaceMember)
    .where(and(withinScope(scope, workspaceMember, workspaceId), eq(workspaceMember.role, 'owner')))

  return row?.owners ?? 0
}

export type InvitationStatus = (typeof WORKSPACE_INVITATION_STATUSES)[number]

const invitationStatusSchema = z.enum(WORKSPACE_INVITATION_STATUSES)

export interface InvitationRow {
  readonly id: string
  readonly workspaceId: string
  readonly email: string
  readonly role: WorkspaceRole
  readonly status: InvitationStatus
  readonly expiresAt: Date
}

const invitationColumns = {
  id: workspaceInvitation.id,
  workspaceId: workspaceInvitation.workspaceId,
  email: workspaceInvitation.email,
  role: workspaceInvitation.role,
  status: workspaceInvitation.status,
  expiresAt: workspaceInvitation.expiresAt,
}

type StoredInvitation = Omit<InvitationRow, 'role' | 'status'> & { readonly role: string; readonly status: string }

/** The database allows only known roles and statuses, so a parse failure means a missing constraint. */
function toInvitation(row: StoredInvitation): InvitationRow {
  return { ...row, role: workspaceRoleSchema.parse(row.role), status: invitationStatusSchema.parse(row.status) }
}

/** An invitation in one of the caller's workspaces, in any status. */
export async function findInvitation(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  invitationId: string,
): Promise<InvitationRow | null> {
  const [row] = await db
    .select(invitationColumns)
    .from(workspaceInvitation)
    .where(and(withinScope(scope, workspaceInvitation, workspaceId), eq(workspaceInvitation.id, invitationId)))
    .limit(1)

  return row === undefined ? null : toInvitation(row)
}

/** A pending, unexpired invitation for an address in one of the caller's workspaces. */
export async function findPendingInvitation(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  email: string,
  now: Date,
): Promise<InvitationRow | null> {
  const [row] = await db
    .select(invitationColumns)
    .from(workspaceInvitation)
    .where(
      and(
        withinScope(scope, workspaceInvitation, workspaceId),
        eq(workspaceInvitation.email, email),
        eq(workspaceInvitation.status, 'pending'),
        gt(workspaceInvitation.expiresAt, now),
      ),
    )
    .limit(1)

  return row === undefined ? null : toInvitation(row)
}

export interface RecipientInvitationRow extends InvitationRow {
  readonly workspaceSlug: string
  readonly workspaceName: string
}

/**
 * An invitation addressed to `email`, which its recipient may see before
 * they are a member. Any other address gets nothing back.
 */
export async function findInvitationForRecipient(
  db: Database,
  invitationId: string,
  email: string,
): Promise<RecipientInvitationRow | null> {
  const [row] = await db
    .select({ ...invitationColumns, workspaceSlug: workspace.slug, workspaceName: workspace.name })
    .from(workspaceInvitation)
    .innerJoin(workspace, eq(workspace.id, workspaceInvitation.workspaceId))
    .where(and(invitationAddressedTo(email), eq(workspaceInvitation.id, invitationId)))
    .limit(1)

  return row === undefined ? null : { ...row, ...toInvitation(row) }
}

/**
 * Pending invitations for an address that have expired. The plugin leaves
 * them "pending", and one would block a new invitation to the same address.
 */
export async function findExpiredPendingInvitations(
  db: Database,
  scope: WorkspaceScope,
  workspaceId: string,
  email: string,
  now: Date,
): Promise<readonly InvitationRow[]> {
  const rows = await db
    .select(invitationColumns)
    .from(workspaceInvitation)
    .where(
      and(
        withinScope(scope, workspaceInvitation, workspaceId),
        eq(workspaceInvitation.email, email),
        eq(workspaceInvitation.status, 'pending'),
        lte(workspaceInvitation.expiresAt, now),
      ),
    )

  return rows.map(toInvitation)
}

/** True when any workspace has a live invitation for this address. For trusted cleanup only: it says nothing about which. */
export async function hasLiveInvitationAddressedTo(db: Database, email: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: workspaceInvitation.id })
    .from(workspaceInvitation)
    .where(and(invitationAddressedTo(email), eq(workspaceInvitation.status, 'pending'), gt(workspaceInvitation.expiresAt, now)))
    .limit(1)

  return row !== undefined
}

/** A workspace by slug, whoever is asking. For trusted code only: the seed and the command line. */
export async function findWorkspaceBySlug(
  db: Database,
  slug: string,
): Promise<{ readonly id: string; readonly slug: string; readonly name: string } | null> {
  const [row] = await db
    .select({ id: workspace.id, slug: workspace.slug, name: workspace.name })
    .from(workspace)
    .where(eq(workspace.slug, slug))
    .limit(1)

  return row ?? null
}
