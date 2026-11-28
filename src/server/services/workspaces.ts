import { eq } from 'drizzle-orm'
import { z } from 'zod'

import type { CallerCredentials, WorkspaceChanges, WorkspaceRefusal } from '../auth/createAuth.ts'
import { createInvitation, deleteUnusedInvitation, findInvitation as findSignInInvitation } from '../auth/invitations.ts'
import { isAllowedDomain, normaliseEmail } from '../auth/signInPolicy.ts'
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
  listMembers,
} from '../db/workspaceReads.ts'
import type { MemberRow } from '../db/workspaceReads.ts'
import { classifyWorkspaceConstraint } from '../db/workspaceConstraints.ts'
import { setMemberRole } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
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
 */

/** Someone signed in, acting on their own behalf. */
export interface WorkspaceCaller {
  readonly account: SignedInAccount
  readonly credentials: CallerCredentials
}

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
  /** The caller's workspaces, for the session. Changes nothing. */
  readonly listForAccount: (accountId: string) => Promise<readonly WorkspaceSummary[]>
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
  readonly cancelInvitation: (caller: WorkspaceCaller, slug: string, invitationId: string) => Promise<WorkspaceOutcome<null>>
  readonly acceptInvitation: (caller: WorkspaceCaller, invitationId: string) => Promise<WorkspaceOutcome<WorkspaceView>>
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

/** A workspace the caller can reach, or why not. Owner-only operations pass `requireOwner`. */
async function reach(
  db: Database,
  caller: WorkspaceCaller,
  slug: string,
  requireOwner: boolean,
): Promise<WorkspaceOutcome<{ readonly workspace: ScopedWorkspace; readonly scope: WorkspaceScope }>> {
  const scope = await loadWorkspaceScope(db, caller.account.id)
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
      const scope = await loadWorkspaceScope(db, accountId)

      return scope.workspaces.map(({ id, slug, name }) => ({ id, slug, name }))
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

      const result = await changes.updateMemberRole(caller.credentials, { workspaceId: workspace.id, memberId: member.memberId, role })

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      // TODO(LIT-13): write this to the audit log, not just the log stream.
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

      const result = await changes.removeMember(caller.credentials, { workspaceId: workspace.id, memberId: member.memberId })

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      // TODO(LIT-13): write this to the audit log, not just the log stream.
      logger.info('workspaces: member removed', { workspaceId: workspace.id, accountId, role: member.role, by: caller.account.id })
      return { kind: 'ok', value: null }
    },

    invite: (caller, slug, input) => invite(dependencies, caller, slug, input),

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

      const result = await changes.cancelInvitation(caller.credentials, { invitationId })

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      // TODO(LIT-13): write this to the audit log, not just the log stream.
      logger.info('workspaces: invitation cancelled', { workspaceId: workspace.id, invitationId, by: caller.account.id })
      await removeUnusedSignInInvitation(dependencies, invitation.email)
      return { kind: 'ok', value: null }
    },

    acceptInvitation: async (caller, invitationId) => {
      const invitation = await findInvitationForRecipient(db, invitationId, normaliseEmail(caller.account.email))

      if (invitation === null || invitation.status !== 'pending' || invitation.expiresAt <= dependencies.now()) {
        return refused('not_found')
      }

      const result = await changes.acceptInvitation(caller.credentials, { invitationId })

      if (result.kind === 'refused') {
        return refused(result.refusal)
      }

      // TODO(LIT-13): write this to the audit log, not just the log stream.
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

  if (!emailSchema.safeParse(email).success) {
    return refused('invalid_email')
  }

  // Sign-in would refuse this address anyway, so the invitation could never be used.
  if (!isAllowedDomain(email, dependencies.allowedDomains)) {
    return refused('domain_not_allowed')
  }

  if ((await findSignInInvitation(db, email))?.revokedAt instanceof Date) {
    return refused('revoked')
  }

  if ((await findMember(db, scope, workspace.id, { email })) !== null) {
    return refused('already_member')
  }

  const now = dependencies.now()
  const pending = await findPendingInvitation(db, scope, workspace.id, email, now)

  if (pending !== null) {
    if (pending.role !== input.role) {
      return refused('already_invited')
    }

    await createInvitation(db, { email, invitedBy: caller.account.id })
    return { kind: 'ok', value: { created: false, invitation: pending } }
  }

  // An expired invitation is still "pending" to the plugin, and the unique
  // index allows one pending invitation per address. Cancel it first.
  for (const expired of await findExpiredPendingInvitations(db, scope, workspace.id, email, now)) {
    const cancelled = await changes.cancelInvitation(caller.credentials, { invitationId: expired.id })

    if (cancelled.kind === 'refused') {
      return refused(cancelled.refusal)
    }
  }

  const result = await changes.createInvitation(caller.credentials, { workspaceId: workspace.id, email, role: input.role })

  if (result.kind === 'refused') {
    return refused(result.refusal)
  }

  await createInvitation(db, { email, invitedBy: caller.account.id })

  // TODO(LIT-13): write this to the audit log, not just the log stream. The
  // invitee's address is personal data in the log stream; decide then
  // whether logs may hold it.
  logger.info('workspaces: invitation created', {
    workspaceId: workspace.id,
    invitationId: result.value.invitationId,
    email,
    role: input.role,
    by: caller.account.id,
  })
  return {
    kind: 'ok',
    value: { created: true, invitation: { id: result.value.invitationId, email, role: input.role, expiresAt: result.value.expiresAt } },
  }
}

/**
 * After a workspace invitation is cancelled, deletes the address's sign-in
 * invitation too, but only when the workspace invitation was all it was for:
 * never accepted, not revoked, no other live workspace invitation and no
 * membership. Otherwise the person keeps their way in.
 */
async function removeUnusedSignInInvitation(dependencies: WorkspaceServiceDependencies, email: string): Promise<void> {
  const { db, logger } = dependencies
  const signIn = await findSignInInvitation(db, email)

  if (signIn === null || signIn.acceptedAt !== null || signIn.revokedAt !== null) {
    return
  }

  if (await hasLiveInvitationAddressedTo(db, email, dependencies.now())) {
    return
  }

  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  if (account !== undefined && (await loadWorkspaceScope(db, account.id)).workspaces.length > 0) {
    return
  }

  // Deletes only if still unused and unrevoked, checked again in the statement.
  if (await deleteUnusedInvitation(db, email)) {
    // TODO(LIT-13): write this to the audit log, not just the log stream.
    logger.info('workspaces: unused sign-in invitation removed with its workspace invitation', { email })
  }
}

function changeRoleFromCommandLine(
  dependencies: WorkspaceServiceDependencies,
  context: { readonly email: string; readonly workspaceId: string; readonly slug: string; readonly memberId: string },
  from: WorkspaceRole,
  role: WorkspaceRole,
): Promise<GrantRoleOutcome> {
  return setMemberRole(dependencies.db, context.memberId, role).then(
    () => {
      // TODO(LIT-13): write this to the audit log, not just the log stream.
      dependencies.logger.info('workspaces: member role changed', {
        workspaceId: context.workspaceId,
        memberId: context.memberId,
        from,
        to: role,
        by: 'command line',
      })
      return { kind: 'changed', email: context.email, workspace: context.slug, from, role }
    },
    (error: unknown) => {
      if (classifyWorkspaceConstraint(error) !== 'last_owner') {
        throw error
      }

      return { kind: 'last_owner', email: context.email, workspace: context.slug }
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

  const scope = await loadWorkspaceScope(db, account.id)
  const current = findReachableWorkspace(scope, target.slug)

  if (current !== null) {
    if (current.role === input.role) {
      return { kind: 'unchanged', email, workspace: target.slug, role: current.role }
    }

    const member = input.changeRole ? await findMember(db, scope, target.id, { accountId: account.id }) : null

    if (member === null) {
      return { kind: 'has_other_role', email, workspace: target.slug, role: current.role }
    }

    return changeRoleFromCommandLine(
      dependencies,
      { email, workspaceId: target.id, slug: target.slug, memberId: member.memberId },
      current.role,
      input.role,
    )
  }

  const result = await changes.addMember({ workspaceId: target.id, accountId: account.id, role: input.role })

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

  // TODO(LIT-13): write this to the audit log, not just the log stream.
  logger.info('workspaces: member added', { workspaceId: target.id, accountId: account.id, role: input.role, by: 'command line' })
  return { kind: 'added', email, workspace: target.slug, role: input.role }
}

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
      return `No workspace "${outcome.workspace}". Run \`make seed\` to create Company, Nextrad and Literad.`
  }
}
