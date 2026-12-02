import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { serverInstance } from '../../instance/server/settings.ts'
import type { Actor } from '../actor.ts'
import type { AuditActor, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type { CallerCredentials, WorkspaceChanges, WorkspaceRefusal } from '../auth/createAuth.ts'
import { createInvitation, deleteUnusedInvitation, findInvitation as findSignInInvitation } from '../auth/invitations.ts'
import { isAllowedDomain, normaliseEmail } from '../auth/signInPolicy.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import { user } from '../db/schema/index.ts'
import {
  countOwners,
  findExpiredPendingInvitations,
  findInvitation,
  findInvitationForRecipient,
  findMember,
  findPendingInvitation,
  findWorkspaceBySlug,
  hasLiveInvitationAddressedTo,
  listLiveInvitationsForRecipient,
  listMembers,
  listPendingInvitations,
} from '../db/workspaceReads.ts'
import type { InvitationRow, MemberRow } from '../db/workspaceReads.ts'
import { classifyWorkspaceConstraint } from '../db/workspaceConstraints.ts'
import { lockMemberRole, setMemberRole } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadAccountWorkspaceScope, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { SignedInAccount } from './session.ts'

/**
 * Workspaces, members and workspace invitations. Knows nothing about HTTP:
 * the REST routes, and later MCP, call it.
 *
 * Every operation reads the caller's scope first. A workspace outside it is
 * `not_found`, exactly like one that does not exist. A workspace inside it
 * where the caller's role is too low is `forbidden`. Only then does a change
 * go to the organization plugin, which checks again.
 *
 * Every change is recorded in the audit log in the same transaction as the
 * change. The log stream carries ids only, never an email address.
 */

/** Someone signed in, acting on their own behalf. */
export interface WorkspaceCaller {
  readonly account: SignedInAccount
  readonly credentials: CallerCredentials
  /** Where the request came from, for the audit log. */
  readonly surface: AuditSurface
}

function actorOf(caller: WorkspaceCaller): AuditActor {
  return { kind: 'account', accountId: caller.account.id, email: caller.account.email }
}

/** `make member` runs at the command line, with no account. */
const OPERATOR: AuditActor = { kind: 'operator' }

/**
 * `revoked`: the address had access revoked (`make revoke`). Inviting it to a
 * workspace would otherwise let it sign in again with its old memberships.
 */
export type WorkspaceServiceRefusal = WorkspaceRefusal | 'invalid_email' | 'domain_not_allowed' | 'revoked'

export type WorkspaceOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: WorkspaceServiceRefusal }

export interface WorkspaceServiceDependencies {
  readonly db: Database
  readonly changes: WorkspaceChanges
  readonly logger: Logger
  /** AUTH_ALLOWED_DOMAINS: an invitation outside them could never be used. */
  readonly allowedDomains: readonly string[]
  readonly now: () => Date
}

export interface WorkspaceSummary {
  readonly id: string
  readonly slug: string
  readonly name: string
}

export interface WorkspaceView extends WorkspaceSummary {
  readonly role: WorkspaceRole
}

export interface InvitationView {
  readonly id: string
  readonly email: string
  readonly role: WorkspaceRole
  readonly expiresAt: Date
}

export type InviteResult = { readonly created: boolean; readonly invitation: InvitationView }

/** An invitation as the person invited sees it, with the workspace it is for. */
export interface ReceivedInvitationView {
  readonly id: string
  readonly role: WorkspaceRole
  readonly expiresAt: Date
  readonly workspace: WorkspaceSummary
}

export type GrantRoleOutcome =
  | { readonly kind: 'added'; readonly email: string; readonly workspace: string; readonly role: WorkspaceRole }
  | { readonly kind: 'unchanged'; readonly email: string; readonly workspace: string; readonly role: WorkspaceRole }
  | { readonly kind: 'has_other_role'; readonly email: string; readonly workspace: string; readonly role: WorkspaceRole }
  | {
      readonly kind: 'changed'
      readonly email: string
      readonly workspace: string
      readonly from: WorkspaceRole
      readonly role: WorkspaceRole
    }
  | { readonly kind: 'last_owner'; readonly email: string; readonly workspace: string }
  | { readonly kind: 'no_account'; readonly email: string }
  | { readonly kind: 'no_workspace'; readonly workspace: string }

export interface WorkspaceService {
  /** The caller's workspaces and their role in each, for the session. Changes nothing. */
  readonly listForAccount: (accountId: string) => Promise<readonly WorkspaceView[]>
  /**
   * The workspaces an actor reaches, with its role in each. For a key that is
   * the lower of the key's role and its person's role (ADR-0015). A revoked key
   * reaches none. Changes nothing, and records no audit entry: it is a read.
   */
  readonly listForActor: (actor: Actor) => Promise<readonly WorkspaceView[]>
  readonly getWorkspace: (caller: WorkspaceCaller, slug: string) => Promise<WorkspaceOutcome<WorkspaceView>>
  readonly listMembers: (caller: WorkspaceCaller, slug: string) => Promise<WorkspaceOutcome<readonly MemberRow[]>>
  readonly changeMemberRole: (
    caller: WorkspaceCaller,
    slug: string,
    accountId: string,
    role: WorkspaceRole,
  ) => Promise<WorkspaceOutcome<null>>
  readonly removeMember: (caller: WorkspaceCaller, slug: string, accountId: string) => Promise<WorkspaceOutcome<null>>
  readonly invite: (
    caller: WorkspaceCaller,
    slug: string,
    input: { readonly email: string; readonly role: WorkspaceRole },
  ) => Promise<WorkspaceOutcome<InviteResult>>
  /** Owners only. Every invitation still pending, expired ones included, so they can be resent or cancelled. */
  readonly listInvitations: (caller: WorkspaceCaller, slug: string) => Promise<WorkspaceOutcome<readonly InvitationView[]>>
  readonly cancelInvitation: (caller: WorkspaceCaller, slug: string, invitationId: string) => Promise<WorkspaceOutcome<null>>
  /** Owners only. Replaces a pending invitation with a new one for the same address and role, with a fresh expiry. */
  readonly resendInvitation: (caller: WorkspaceCaller, slug: string, invitationId: string) => Promise<WorkspaceOutcome<InvitationView>>
  /** The caller's own live invitations, to workspaces they are not yet in. Changes nothing. */
  readonly listReceivedInvitations: (caller: WorkspaceCaller) => Promise<readonly ReceivedInvitationView[]>
  readonly acceptInvitation: (caller: WorkspaceCaller, invitationId: string) => Promise<WorkspaceOutcome<WorkspaceView>>
  readonly declineInvitation: (caller: WorkspaceCaller, invitationId: string) => Promise<WorkspaceOutcome<null>>
  /**
   * For `make member`: gives an existing account a role, with no signed-in
   * caller. An existing different role changes only with `changeRole`.
   */
  readonly grantRole: (input: GrantRoleInput) => Promise<GrantRoleOutcome>
}

export interface GrantRoleInput {
  readonly email: string
  readonly workspaceSlug: string
  readonly role: WorkspaceRole
  readonly changeRole: boolean
}

const emailSchema = z.email()

function refused<Value>(refusal: WorkspaceServiceRefusal): WorkspaceOutcome<Value> {
  return { kind: 'refused', refusal }
}

function invitationView(row: InvitationRow): InvitationView {
  return { id: row.id, email: row.email, role: row.role, expiresAt: row.expiresAt }
}

/** A workspace the caller can reach, or why not. Owner-only operations pass `requireOwner`. */
async function reach(
  db: Database,
  caller: WorkspaceCaller,
  slug: string,
  requireOwner: boolean,
): Promise<WorkspaceOutcome<{ readonly workspace: ScopedWorkspace; readonly scope: WorkspaceScope }>> {
  const scope = await loadAccountWorkspaceScope(db, caller.account.id)
  const reached = findReachableWorkspace(scope, slug)

  if (reached === null) {
    return refused('not_found')
  }

  if (requireOwner && reached.role !== 'owner') {
    return refused('forbidden')
  }

  return { kind: 'ok', value: { workspace: reached, scope } }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createWorkspaceService(dependencies: WorkspaceServiceDependencies): WorkspaceService {
  const { db, changes, logger } = dependencies

  return {
    listForAccount: async (accountId) => {
      const scope = await loadAccountWorkspaceScope(db, accountId)

      return scope.workspaces.map(({ id, slug, name, role }) => ({ id, slug, name, role }))
    },

    listForActor: async (actor) => {
      const scope = await loadWorkspaceScope(db, actor)

      return scope.workspaces.map(({ id, slug, name, role }) => ({ id, slug, name, role }))
    },

    getWorkspace: async (caller, slug) => {
      const reached = await reach(db, caller, slug, false)

      return reached.kind === 'refused' ? reached : { kind: 'ok', value: reached.value.workspace }
    },

    listMembers: async (caller, slug) => {
      const reached = await reach(db, caller, slug, false)

      if (reached.kind === 'refused') {
        return reached
      }

      return { kind: 'ok', value: await listMembers(db, reached.value.scope, reached.value.workspace.id) }
    },

    changeMemberRole: async (caller, slug, accountId, role) => {
      const reached = await reach(db, caller, slug, true)

      if (reached.kind === 'refused') {
        return reached
      }

      const { scope, workspace } = reached.value
      const member = await findMember(db, scope, workspace.id, { accountId })

      if (member === null) {
        return refused('not_found')
      }

      if (member.role === role) {
        return { kind: 'ok', value: null }
      }

      // The plugin has its own check, but only when owners demote themselves.
      // This one holds whoever is demoted.
      if (member.role === 'owner' && (await countOwners(db, scope, workspace.id)) <= 1) {
        return refused('last_owner')
      }

      // `from` is the role read above, outside the plugin's transaction. A
      // concurrent change could make it stale. Accepted: an internal tool with
      // about 5 users, and the entry still records the role set.
      const result = await changes.updateMemberRole(
        caller.credentials,
        { workspaceId: workspace.id, memberId: member.memberId, role },
        () => ({
          action: 'workspace.member_role_changed',
          actor: actorOf(caller),
          surface: caller.surface,
          workspaceId: workspace.id,
          targetId: accountId,
          details: { from: member.role, to: role },
        }),
      )

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      logger.info('workspaces: member role changed', {
        workspaceId: workspace.id,
        accountId,
        from: member.role,
        to: role,
        by: caller.account.id,
      })
      return { kind: 'ok', value: null }
    },

    removeMember: async (caller, slug, accountId) => {
      const reached = await reach(db, caller, slug, true)

      if (reached.kind === 'refused') {
        return reached
      }

      const { scope, workspace } = reached.value
      const member = await findMember(db, scope, workspace.id, { accountId })

      if (member === null) {
        return refused('not_found')
      }

      if (member.role === 'owner' && (await countOwners(db, scope, workspace.id)) <= 1) {
        return refused('last_owner')
      }

      const result = await changes.removeMember(caller.credentials, { workspaceId: workspace.id, memberId: member.memberId }, () => ({
        action: 'workspace.member_removed',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: workspace.id,
        targetId: accountId,
        details: { role: member.role },
      }))

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      logger.info('workspaces: member removed', { workspaceId: workspace.id, accountId, role: member.role, by: caller.account.id })
      return { kind: 'ok', value: null }
    },

    invite: (caller, slug, input) => invite(dependencies, caller, slug, input),

    listInvitations: async (caller, slug) => {
      const reached = await reach(db, caller, slug, true)

      if (reached.kind === 'refused') {
        return reached
      }

      const rows = await listPendingInvitations(db, reached.value.scope, reached.value.workspace.id)

      return { kind: 'ok', value: rows.map(invitationView) }
    },

    resendInvitation: (caller, slug, invitationId) => resendInvitation(dependencies, caller, slug, invitationId),

    listReceivedInvitations: async (caller) => {
      const email = normaliseEmail(caller.account.email)
      const [invitations, scope] = await Promise.all([
        listLiveInvitationsForRecipient(db, email, dependencies.now()),
        loadAccountWorkspaceScope(db, caller.account.id),
      ])

      // One the caller cannot accept, because they are already a member, would only confuse.
      return invitations
        .filter((invitation) => findReachableWorkspace(scope, invitation.workspaceSlug) === null)
        .map((invitation) => ({
          id: invitation.id,
          role: invitation.role,
          expiresAt: invitation.expiresAt,
          workspace: { id: invitation.workspaceId, slug: invitation.workspaceSlug, name: invitation.workspaceName },
        }))
    },

    declineInvitation: async (caller, invitationId) => {
      const email = normaliseEmail(caller.account.email)
      const invitation = await findInvitationForRecipient(db, invitationId, email)

      // The plugin does not check expiry when rejecting, so Lumen does: an
      // expired invitation can be neither accepted nor declined.
      if (invitation === null || invitation.status !== 'pending' || invitation.expiresAt <= dependencies.now()) {
        return refused('not_found')
      }

      const result = await changes.rejectInvitation(caller.credentials, { invitationId }, () => ({
        action: 'workspace.invitation_declined',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: invitation.workspaceId,
        targetId: invitationId,
        details: { email, role: invitation.role },
      }))

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      logger.info('workspaces: invitation declined', { workspaceId: invitation.workspaceId, invitationId, accountId: caller.account.id })
      return { kind: 'ok', value: null }
    },

    cancelInvitation: async (caller, slug, invitationId) => {
      const reached = await reach(db, caller, slug, true)

      if (reached.kind === 'refused') {
        return reached
      }

      const { scope, workspace } = reached.value
      const invitation = await findInvitation(db, scope, workspace.id, invitationId)

      if (invitation === null || invitation.status !== 'pending') {
        return refused('not_found')
      }

      const result = await changes.cancelInvitation(caller.credentials, { invitationId }, () => ({
        action: 'workspace.invitation_cancelled',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: workspace.id,
        targetId: invitationId,
        details: { email: invitation.email, reason: 'cancelled' },
      }))

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      logger.info('workspaces: invitation cancelled', { workspaceId: workspace.id, invitationId, by: caller.account.id })
      await removeUnusedSignInInvitation(dependencies, caller, invitation.email)
      return { kind: 'ok', value: null }
    },

    acceptInvitation: async (caller, invitationId) => {
      const invitation = await findInvitationForRecipient(db, invitationId, normaliseEmail(caller.account.email))

      if (invitation === null || invitation.status !== 'pending' || invitation.expiresAt <= dependencies.now()) {
        return refused('not_found')
      }

      // The database refuses a second membership too, but inside the
      // transaction the plugin's own clean-up then fails on the aborted
      // transaction and hides that refusal. Checking first gives the clear
      // answer. A membership added between this read and the change still
      // rolls everything back, but answers as an unexpected error.
      if (findReachableWorkspace(await loadAccountWorkspaceScope(db, caller.account.id), invitation.workspaceSlug) !== null) {
        return refused('already_member')
      }

      // One entry: accepting is how the membership is made, so it records both.
      const result = await changes.acceptInvitation(caller.credentials, { invitationId }, () => ({
        action: 'workspace.invitation_accepted',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: invitation.workspaceId,
        targetId: invitationId,
        details: { role: invitation.role },
      }))

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      logger.info('workspaces: invitation accepted', {
        workspaceId: invitation.workspaceId,
        invitationId,
        accountId: caller.account.id,
        role: invitation.role,
      })
      return {
        kind: 'ok',
        value: { id: invitation.workspaceId, slug: invitation.workspaceSlug, name: invitation.workspaceName, role: invitation.role },
      }
    },

    grantRole: (input) => grantRole(dependencies, input),
  }
}

/**
 * Why `email` may not be invited to the workspace, or null when it may. The
 * one check for inviting and for resending. `email` must be normalised.
 */
async function refusalToInvite(
  dependencies: WorkspaceServiceDependencies,
  scope: WorkspaceScope,
  workspaceId: string,
  email: string,
): Promise<WorkspaceServiceRefusal | null> {
  if (!emailSchema.safeParse(email).success) {
    return 'invalid_email'
  }

  // Sign-in would refuse this address anyway, so the invitation could never be used.
  if (!isAllowedDomain(email, dependencies.allowedDomains)) {
    return 'domain_not_allowed'
  }

  // Inviting a revoked address would let it back in with its old memberships.
  if ((await findSignInInvitation(dependencies.db, email))?.revokedAt instanceof Date) {
    return 'revoked'
  }

  if ((await findMember(dependencies.db, scope, workspaceId, { email })) !== null) {
    return 'already_member'
  }

  return null
}

/**
 * Invites an address to a workspace, and to sign in.
 *
 * Order matters for retries. The workspace invitation is created first, and
 * the sign-in invitation only once that succeeds, so a refused invitation
 * leaves nothing behind. If the sign-in write then fails, a retry finds the
 * pending workspace invitation, writes the sign-in invitation (idempotent),
 * and returns the same invitation.
 */
async function invite(
  dependencies: WorkspaceServiceDependencies,
  caller: WorkspaceCaller,
  slug: string,
  input: { readonly email: string; readonly role: WorkspaceRole },
): Promise<WorkspaceOutcome<InviteResult>> {
  const { db, changes, logger } = dependencies
  const reached = await reach(db, caller, slug, true)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace } = reached.value
  const email = normaliseEmail(input.email)
  const refusal = await refusalToInvite(dependencies, scope, workspace.id, email)

  if (refusal !== null) {
    return refused(refusal)
  }

  const now = dependencies.now()
  const pending = await findPendingInvitation(db, scope, workspace.id, email, now)

  if (pending !== null) {
    if (pending.role !== input.role) {
      return refused('already_invited')
    }

    await createSignInInvitation(db, caller, email)
    return { kind: 'ok', value: { created: false, invitation: pending } }
  }

  // An expired invitation is still "pending" to the plugin, and the unique
  // index allows one pending invitation per address. Cancel it first.
  for (const expired of await findExpiredPendingInvitations(db, scope, workspace.id, email, now)) {
    const cancelled = await changes.cancelInvitation(caller.credentials, { invitationId: expired.id }, () => ({
      action: 'workspace.invitation_cancelled',
      actor: actorOf(caller),
      surface: caller.surface,
      workspaceId: workspace.id,
      targetId: expired.id,
      details: { email, reason: 'expired' },
    }))

    if (cancelled.kind === 'refused') {
      return refused(cancelled.refusal)
    }
  }

  const result = await changes.createInvitation(caller.credentials, { workspaceId: workspace.id, email, role: input.role }, (created) => ({
    action: 'workspace.invitation_created',
    actor: actorOf(caller),
    surface: caller.surface,
    workspaceId: workspace.id,
    targetId: created.invitationId,
    details: { email, role: input.role },
  }))

  if (result.kind === 'refused') {
    return refused(result.refusal)
  }

  await createSignInInvitation(db, caller, email)

  // The invitee's address is in the audit log. The log stream gets ids only.
  logger.info('workspaces: invitation created', {
    workspaceId: workspace.id,
    invitationId: result.value.invitationId,
    role: input.role,
    by: caller.account.id,
  })
  return {
    kind: 'ok',
    value: { created: true, invitation: { id: result.value.invitationId, email, role: input.role, expiresAt: result.value.expiresAt } },
  }
}

/**
 * Resends a pending invitation: cancels it (reason `resent`) and creates a
 * new one for the same address and role, with a fresh expiry, in one
 * transaction. The plugin also has an in-place `resend` option that only
 * moves the expiry; replacing it instead gives the new invitation its own id
 * and its own `workspace.invitation_created` entry.
 *
 * A retry after a failure is safe: the transaction rolled back, so the old
 * invitation is still pending and resending it again works.
 */
async function resendInvitation(
  dependencies: WorkspaceServiceDependencies,
  caller: WorkspaceCaller,
  slug: string,
  invitationId: string,
): Promise<WorkspaceOutcome<InvitationView>> {
  const { db, changes, logger } = dependencies
  const reached = await reach(db, caller, slug, true)

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace } = reached.value
  const invitation = await findInvitation(db, scope, workspace.id, invitationId)

  if (invitation === null || invitation.status !== 'pending') {
    return refused('not_found')
  }

  // The same refusals as inviting the address afresh, such as a domain no
  // longer allowed. Checked before the change, so a refused resend leaves the
  // old invitation alone.
  const refusal = await refusalToInvite(dependencies, scope, workspace.id, invitation.email)

  if (refusal !== null) {
    return refused(refusal)
  }

  const result = await changes.replaceInvitation(
    caller.credentials,
    { invitationId, workspaceId: workspace.id, email: invitation.email, role: invitation.role },
    {
      cancelled: () => ({
        action: 'workspace.invitation_cancelled',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: workspace.id,
        targetId: invitationId,
        details: { email: invitation.email, reason: 'resent' },
      }),
      created: (created) => ({
        action: 'workspace.invitation_created',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: workspace.id,
        targetId: created.invitationId,
        details: { email: invitation.email, role: invitation.role },
      }),
    },
  )

  if (result.kind === 'refused') {
    return refused(result.refusal)
  }

  // The sign-in invitation may have been removed by hand or never written
  // (see `invite`). Writing it again is idempotent.
  await createSignInInvitation(db, caller, invitation.email)

  logger.info('workspaces: invitation resent', {
    workspaceId: workspace.id,
    invitationId,
    replacedBy: result.value.invitationId,
    by: caller.account.id,
  })
  return {
    kind: 'ok',
    value: { id: result.value.invitationId, email: invitation.email, role: invitation.role, expiresAt: result.value.expiresAt },
  }
}

/**
 * Lets the address sign in, so it can accept a workspace invitation. Records
 * a new sign-in invitation in the same transaction. One that already exists
 * is left alone and records nothing, which keeps a retry of `invite` safe.
 */
async function createSignInInvitation(db: Database, caller: WorkspaceCaller, email: string): Promise<void> {
  await db.transaction(async (tx) => {
    const created = await createInvitation(tx, { email, invitedBy: caller.account.id })

    if (created.kind === 'created') {
      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'invitation.created',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: null,
        targetId: created.id,
        details: { email },
      })
    }
  })
}

/**
 * After a workspace invitation is cancelled, deletes the address's sign-in
 * invitation too, but only when the workspace invitation was all it was for:
 * the caller sent it, it was never accepted, it is not revoked, and the
 * address has no other live workspace invitation and no membership.
 * Otherwise the person keeps their way in. A sign-in invitation a platform
 * admin or the command line sent is never removed here.
 */
async function removeUnusedSignInInvitation(
  dependencies: WorkspaceServiceDependencies,
  caller: WorkspaceCaller,
  email: string,
): Promise<void> {
  const { db, logger } = dependencies
  const signIn = await findSignInInvitation(db, email)

  if (signIn === null || signIn.invitedBy !== caller.account.id || signIn.acceptedAt !== null || signIn.revokedAt !== null) {
    return
  }

  if (await hasLiveInvitationAddressedTo(db, email, dependencies.now())) {
    return
  }

  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  if (account !== undefined && (await loadAccountWorkspaceScope(db, account.id)).workspaces.length > 0) {
    return
  }

  // Deletes only if still the caller's, unused and unrevoked, checked again in the statement.
  const removed = await db.transaction(async (tx) => {
    const invitationId = await deleteUnusedInvitation(tx, email, caller.account.id)

    if (invitationId !== null) {
      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'invitation.removed',
        actor: actorOf(caller),
        surface: caller.surface,
        workspaceId: null,
        targetId: invitationId,
        details: { email },
      })
    }

    return invitationId
  })

  if (removed !== null) {
    logger.info('workspaces: unused sign-in invitation removed with its workspace invitation', { invitationId: removed })
  }
}

/** What a direct role change did. */
export type DirectRoleChange =
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'changed'; readonly from: WorkspaceRole }
  | { readonly kind: 'last_owner' }

/** Who made a change that has no signed-in caller session behind it: the command line, or a platform admin. */
export interface ChangeAuthor {
  readonly actor: AuditActor
  readonly surface: AuditSurface
}

/**
 * Changes a member's role with Lumen's own write, not the plugin's: for
 * `make member --change-role` and a platform admin (ADR-0005). The plugin's
 * role change needs an owner's session in that workspace, and neither has
 * one.
 *
 * The role change and its audit entry are one transaction. The role it
 * replaces is read inside that transaction, with the row locked, so `from` is
 * the role that was really there. The owner trigger runs at commit, so a
 * refusal rolls both back and answers `last_owner`.
 */
export function changeMemberRoleDirectly(
  dependencies: Pick<WorkspaceServiceDependencies, 'db' | 'logger'>,
  target: { readonly accountId: string; readonly workspaceId: string; readonly memberId: string },
  role: WorkspaceRole,
  author: ChangeAuthor,
): Promise<DirectRoleChange> {
  const change = dependencies.db.transaction(async (tx): Promise<WorkspaceRole> => {
    const from = await lockMemberRole(tx, target.memberId)

    if (from === null) {
      throw new Error(`Membership ${target.memberId} in workspace ${target.workspaceId} was removed while its role was being changed`)
    }

    if (from === role) {
      return from
    }

    await setMemberRole(tx, target.memberId, role)
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'workspace.member_role_changed',
      actor: author.actor,
      surface: author.surface,
      workspaceId: target.workspaceId,
      targetId: target.accountId,
      details: { from, to: role },
    })
    return from
  })

  return change.then(
    (from): DirectRoleChange => {
      if (from === role) {
        return { kind: 'unchanged' }
      }

      dependencies.logger.info('workspaces: member role changed', {
        workspaceId: target.workspaceId,
        memberId: target.memberId,
        from,
        to: role,
        by: author.actor.kind === 'account' ? author.actor.accountId : 'command line',
      })
      return { kind: 'changed', from }
    },
    (error: unknown): DirectRoleChange => {
      if (classifyWorkspaceConstraint(error) !== 'last_owner') {
        throw error
      }

      return { kind: 'last_owner' }
    },
  )
}

/** `make member`. Trusted code: there is no caller, so the scope used is the target account's own. */
async function grantRole(dependencies: WorkspaceServiceDependencies, input: GrantRoleInput): Promise<GrantRoleOutcome> {
  const { db, changes, logger } = dependencies
  const email = normaliseEmail(input.email)
  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  if (account === undefined) {
    return { kind: 'no_account', email }
  }

  const target = await findWorkspaceBySlug(db, input.workspaceSlug)

  if (target === null) {
    return { kind: 'no_workspace', workspace: input.workspaceSlug }
  }

  const scope = await loadAccountWorkspaceScope(db, account.id)
  const current = findReachableWorkspace(scope, target.slug)

  if (current !== null) {
    if (current.role === input.role) {
      return { kind: 'unchanged', email, workspace: target.slug, role: current.role }
    }

    const member = input.changeRole ? await findMember(db, scope, target.id, { accountId: account.id }) : null

    if (member === null) {
      return { kind: 'has_other_role', email, workspace: target.slug, role: current.role }
    }

    const changed = await changeMemberRoleDirectly(
      dependencies,
      { accountId: account.id, workspaceId: target.id, memberId: member.memberId },
      input.role,
      { actor: OPERATOR, surface: 'cli' },
    )

    switch (changed.kind) {
      case 'unchanged':
        return { kind: 'unchanged', email, workspace: target.slug, role: input.role }
      case 'changed':
        return { kind: 'changed', email, workspace: target.slug, from: changed.from, role: input.role }
      case 'last_owner':
        return { kind: 'last_owner', email, workspace: target.slug }
    }
  }

  const result = await changes.addMember({ workspaceId: target.id, accountId: account.id, role: input.role }, () => ({
    action: 'workspace.member_added',
    actor: OPERATOR,
    surface: 'cli',
    workspaceId: target.id,
    targetId: account.id,
    details: { role: input.role },
  }))

  if (result.kind === 'refused') {
    // A membership added between the read above and this call.
    if (result.refusal === 'already_member') {
      return { kind: 'unchanged', email, workspace: target.slug, role: input.role }
    }

    // The first member of a workspace must be an owner (migration 0003).
    if (result.refusal === 'last_owner') {
      return { kind: 'last_owner', email, workspace: target.slug }
    }

    throw new Error(`The organization plugin refused to add ${email} to ${target.slug}: ${result.refusal}`)
  }

  logger.info('workspaces: member added', { workspaceId: target.id, accountId: account.id, role: input.role, by: 'command line' })
  return { kind: 'added', email, workspace: target.slug, role: input.role }
}

/** The instance's seeded workspaces by name, such as "Company, Nextrad and Literad". */
const SEEDED_WORKSPACE_NAMES = new Intl.ListFormat('en-AU', { type: 'conjunction' }).format(serverInstance.seedWorkspaces.map((seed) => seed.name))

/** One line for the person running `make member`. */
export function describeGrantRoleOutcome(outcome: GrantRoleOutcome): string {
  switch (outcome.kind) {
    case 'added':
      return `${outcome.email} is now ${outcome.role} in ${outcome.workspace}.`
    case 'unchanged':
      return `${outcome.email} is already ${outcome.role} in ${outcome.workspace}. Nothing changed.`
    case 'has_other_role':
      return `${outcome.email} is already ${outcome.role} in ${outcome.workspace}. Nothing changed. To change it, add CHANGE=yes (npm: --change-role).`
    case 'changed':
      return `${outcome.email} was ${outcome.from} and is now ${outcome.role} in ${outcome.workspace}.`
    case 'last_owner':
      return `${outcome.email} was not given that role in ${outcome.workspace}: a workspace with members must keep an owner. Give someone the owner role first.`
    case 'no_account':
      return `No account for ${outcome.email}. Invite the address with \`make invite\`, and have them sign in once, first.`
    case 'no_workspace':
      return `No workspace "${outcome.workspace}". Run \`make seed\` to create ${SEEDED_WORKSPACE_NAMES}.`
  }
}
