import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { z } from 'zod'

import type { AuditActor, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import type { WorkspaceChanges } from '../auth/createAuth.ts'
import { inviteAddress } from '../auth/inviteAddress.ts'
import { isPlatformAdmin } from '../auth/platformAdmins.ts'
import { reinstateAccess, revokeAccess } from '../auth/revocation.ts'
import { redactRevision } from './revisionRedaction.ts'
import type { RedactedRevision, RedactRevisionInput } from './revisionRedaction.ts'
import { normaliseEmail } from '../auth/signInPolicy.ts'
import { findAccountForAdministration, listAccountsForAdministration, listUnusedSignInInvitations } from '../db/accountReads.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import { workspace } from '../db/schema/index.ts'
import { WORKSPACE_SLUG_PATTERN } from '../db/schema/workspaces.ts'
import {
  countMembersForAdministration,
  findWorkspaceBySlug,
  listMembersForAdministration,
  listPendingInvitationsForAdministration,
  listWorkspacesForAdministration,
} from '../db/workspaceReads.ts'
import type { InvitationRow, MemberRow, WorkspaceWithMemberCount } from '../db/workspaceReads.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { SignedInAccount } from './session.ts'
import { changeMemberRoleDirectly } from './workspaces.ts'
import type { WorkspaceSummary } from './workspaces.ts'

/**
 * What a platform admin does from the admin screens: create and rename
 * workspaces, give accounts a role in any workspace, invite addresses to sign
 * in, and revoke or reinstate access (ADR-0005). Knows nothing about HTTP.
 *
 * Every operation checks the caller is a platform admin first. Anyone else
 * gets `not_found`, the same answer as for a route that does not exist, so
 * nobody learns the admin surface is there.
 *
 * A platform admin sees a workspace's name, members and invitations here.
 * That is not access to the workspace: its content still needs a membership,
 * which the scope checks (ADR-0003).
 *
 * Every change commits with its audit entry. The actor is the admin's
 * account. The log stream carries ids only.
 */

/** A signed-in platform admin, or someone claiming to be one. No session credentials: nothing here calls the plugin as them. */
export interface PlatformAdminCaller {
  readonly account: SignedInAccount
  readonly surface: AuditSurface
}

export type PlatformAdminRefusal =
  /** The caller is not a platform admin, or the workspace does not exist. */
  | 'not_found'
  | 'invalid_slug'
  | 'invalid_name'
  /** Another workspace already has this slug. */
  | 'slug_taken'
  /** No account with this id: the person must sign in once first. */
  | 'unknown_account'
  /** The change would leave a workspace with members but no owner, or make a first member who is not one. */
  | 'last_owner'
  | 'invalid_email'
  | 'domain_not_allowed'
  /** The address had access revoked. Reinstate it instead of inviting it. */
  | 'revoked'
  /** The address has no sign-in invitation. */
  | 'not_invited'
  /** An admin may not revoke their own access: they would lock themselves out mid-request. */
  | 'cannot_revoke_self'
  /** The address is the last platform admin who can sign in. */
  | 'last_platform_admin'
  /** The record is at this revision now, so its content cannot be removed yet (VEL-578). */
  | 'current_revision'
  /** This revision's content was removed before. */
  | 'already_redacted'

export type PlatformAdminOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: PlatformAdminRefusal }

export interface PlatformAdminDependencies {
  readonly db: Database
  readonly changes: Pick<WorkspaceChanges, 'addMember'>
  readonly logger: Logger
  /** AUTH_ALLOWED_DOMAINS. */
  readonly allowedDomains: readonly string[]
  readonly now: () => Date
}

export interface AdminWorkspaceView extends WorkspaceSummary {
  readonly memberCount: number
  readonly createdAt: Date
}

export interface AdminWorkspaceDetail {
  readonly workspace: WorkspaceSummary
  readonly members: readonly MemberRow[]
  /** Pending invitations, expired ones included. */
  readonly invitations: readonly InvitationRow[]
}

/** `signed_in`: has an account and may sign in. `not_invited`: has an account but no invitation row, so sign-in refuses it. */
export type AccountAccess = 'signed_in' | 'revoked' | 'not_invited'

export interface AdminAccountView {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly createdAt: Date
  readonly platformAdmin: boolean
  readonly access: AccountAccess
}

export interface AdminSignInInvitationView {
  readonly id: string
  readonly email: string
  readonly invitedAt: Date
  readonly state: 'invited' | 'revoked'
}

export interface AdminAccounts {
  readonly accounts: readonly AdminAccountView[]
  /** Addresses invited to sign in that have no account yet. */
  readonly invitations: readonly AdminSignInInvitationView[]
}

export type SetRoleResult =
  | { readonly kind: 'added'; readonly role: WorkspaceRole }
  | { readonly kind: 'changed'; readonly from: WorkspaceRole; readonly role: WorkspaceRole }
  | { readonly kind: 'unchanged'; readonly role: WorkspaceRole }

export interface PlatformAdminService {
  /** True for a platform admin. Changes nothing. */
  readonly isPlatformAdmin: (accountId: string) => Promise<boolean>
  readonly listWorkspaces: (caller: PlatformAdminCaller) => Promise<PlatformAdminOutcome<readonly AdminWorkspaceView[]>>
  readonly getWorkspace: (caller: PlatformAdminCaller, slug: string) => Promise<PlatformAdminOutcome<AdminWorkspaceDetail>>
  /** `ownerAccountId` defaults to the caller. `created` is false when an unfinished earlier create was finished. */
  readonly createWorkspace: (
    caller: PlatformAdminCaller,
    input: { readonly slug: string; readonly name: string; readonly ownerAccountId: string | null },
  ) => Promise<PlatformAdminOutcome<{ readonly created: boolean; readonly workspace: WorkspaceSummary }>>
  readonly renameWorkspace: (
    caller: PlatformAdminCaller,
    slug: string,
    name: string,
  ) => Promise<PlatformAdminOutcome<{ readonly renamed: boolean; readonly workspace: WorkspaceSummary }>>
  /** Adds the account to the workspace with `role`, or changes the role it has there. */
  readonly setMemberRole: (
    caller: PlatformAdminCaller,
    slug: string,
    accountId: string,
    role: WorkspaceRole,
  ) => Promise<PlatformAdminOutcome<SetRoleResult>>
  readonly listAccounts: (caller: PlatformAdminCaller) => Promise<PlatformAdminOutcome<AdminAccounts>>
  readonly inviteToSignIn: (
    caller: PlatformAdminCaller,
    email: string,
  ) => Promise<PlatformAdminOutcome<{ readonly created: boolean; readonly email: string }>>
  readonly revokeAccess: (
    caller: PlatformAdminCaller,
    email: string,
  ) => Promise<PlatformAdminOutcome<{ readonly changed: boolean; readonly email: string; readonly sessionsEnded: number }>>
  readonly reinstateAccess: (
    caller: PlatformAdminCaller,
    email: string,
  ) => Promise<PlatformAdminOutcome<{ readonly changed: boolean; readonly email: string }>>
  /** Removes one revision's content (VEL-578, ADR-0021). The admin reads no content, and the entry names the record, the revision and a reason. */
  readonly redactRevision: (
    caller: PlatformAdminCaller,
    input: RedactRevisionInput,
  ) => Promise<PlatformAdminOutcome<RedactedRevision>>
}

/** Workspace names: trimmed, 1 to 100 characters. */
const nameSchema = z.string().trim().min(1).max(100)
const slugSchema = z.string().max(100).regex(new RegExp(WORKSPACE_SLUG_PATTERN, 'u'))

function refused<Value>(refusal: PlatformAdminRefusal): PlatformAdminOutcome<Value> {
  return { kind: 'refused', refusal }
}

function ok<Value>(value: Value): PlatformAdminOutcome<Value> {
  return { kind: 'ok', value }
}

function actorOf(caller: PlatformAdminCaller): AuditActor {
  return { kind: 'account', accountId: caller.account.id, email: caller.account.email }
}

function summaryOf(row: WorkspaceWithMemberCount): AdminWorkspaceView {
  return { id: row.id, slug: row.slug, name: row.name, memberCount: row.memberCount, createdAt: row.createdAt }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createPlatformAdminService(dependencies: PlatformAdminDependencies): PlatformAdminService {
  const { db } = dependencies

  /** Runs `operation` for a platform admin. Anyone else gets `not_found`, whatever they asked. */
  async function asAdmin<Value>(
    caller: PlatformAdminCaller,
    operation: () => Promise<PlatformAdminOutcome<Value>>,
  ): Promise<PlatformAdminOutcome<Value>> {
    return (await isPlatformAdmin(db, caller.account.id)) ? operation() : refused('not_found')
  }

  return {
    isPlatformAdmin: (accountId) => isPlatformAdmin(db, accountId),

    listWorkspaces: (caller) => asAdmin(caller, async () => ok((await listWorkspacesForAdministration(db)).map(summaryOf))),

    getWorkspace: (caller, slug) =>
      asAdmin(caller, async () => {
        const found = await findWorkspaceBySlug(db, slug)

        if (found === null) {
          return refused('not_found')
        }

        const [members, invitations] = await Promise.all([
          listMembersForAdministration(db, found.id),
          listPendingInvitationsForAdministration(db, found.id),
        ])

        return ok({ workspace: found, members, invitations })
      }),

    createWorkspace: (caller, input) => asAdmin(caller, () => createWorkspace(dependencies, caller, input)),

    renameWorkspace: (caller, slug, name) => asAdmin(caller, () => renameWorkspace(dependencies, caller, slug, name)),

    setMemberRole: (caller, slug, accountId, role) => asAdmin(caller, () => setMemberRole(dependencies, caller, slug, accountId, role)),

    listAccounts: (caller) =>
      asAdmin(caller, async () => {
        const [accounts, unused] = await Promise.all([listAccountsForAdministration(db), listUnusedSignInInvitations(db)])

        return ok({
          accounts: accounts.map((row) => ({
            id: row.id,
            name: row.name,
            email: row.email,
            createdAt: row.createdAt,
            platformAdmin: row.platformAdmin,
            access: row.invitation === null ? 'not_invited' : row.invitation.revokedAt === null ? 'signed_in' : 'revoked',
          })),
          invitations: unused.map((row) => ({
            id: row.id,
            email: row.email,
            invitedAt: row.createdAt,
            state: row.revokedAt === null ? 'invited' : 'revoked',
          })),
        })
      }),

    inviteToSignIn: (caller, email) =>
      asAdmin(caller, async () => {
        const outcome = await inviteAddress(db, {
          email,
          allowedDomains: dependencies.allowedDomains,
          actor: actorOf(caller),
          surface: caller.surface,
        })

        switch (outcome.kind) {
          case 'invited':
            dependencies.logger.info('admin: address invited to sign in', { by: caller.account.id })
            return ok({ created: true, email: outcome.email })
          case 'already_invited':
            return ok({ created: false, email: outcome.email })
          case 'revoked':
          case 'invalid_email':
          case 'domain_not_allowed':
            return refused(outcome.kind)
        }
      }),

    revokeAccess: (caller, email) =>
      asAdmin(caller, async () => {
        if (normaliseEmail(email) === normaliseEmail(caller.account.email)) {
          return refused('cannot_revoke_self')
        }

        const outcome = await revokeAccess(db, {
          email,
          now: dependencies.now(),
          allowedDomains: dependencies.allowedDomains,
          actor: actorOf(caller),
          surface: caller.surface,
        })

        if (outcome.kind === 'not_invited' || outcome.kind === 'last_platform_admin') {
          return refused(outcome.kind)
        }

        dependencies.logger.info('admin: access revoked', { by: caller.account.id, changed: outcome.kind === 'revoked', sessionsEnded: outcome.sessionsEnded })
        return ok({ changed: outcome.kind === 'revoked', email: outcome.email, sessionsEnded: outcome.sessionsEnded })
      }),

    reinstateAccess: (caller, email) =>
      asAdmin(caller, async () => {
        const outcome = await reinstateAccess(db, { email, actor: actorOf(caller), surface: caller.surface })

        if (outcome.kind === 'not_invited') {
          return refused('not_invited')
        }

        dependencies.logger.info('admin: access reinstated', { by: caller.account.id, changed: outcome.kind === 'reinstated' })
        return ok({ changed: outcome.kind === 'reinstated', email: outcome.email })
      }),

    redactRevision: (caller, input) =>
      asAdmin(caller, async () => {
        const outcome = await redactRevision(
          { db, logger: dependencies.logger, now: dependencies.now },
          { accountId: caller.account.id, email: caller.account.email, surface: caller.surface },
          input,
        )

        return outcome.kind === 'ok' ? ok(outcome.value) : refused(outcome.refusal)
      }),
  }
}

/**
 * Creates a workspace and makes its first owner, in two steps.
 *
 * Step one writes the workspace and its `workspace.created` entry in one
 * transaction. Lumen writes it directly, like `lumen seed`: the plugin's
 * create call would make the admin its owner whether or not they should be
 * one (ADR-0005). Step two adds the owner through the plugin, which writes
 * `workspace.member_added` in its own transaction.
 *
 * A failure between the two leaves a workspace with no members. Retrying the
 * same slug and name finishes it: a workspace with that slug, that name and
 * no members gets the owner, and nothing new is recorded for the workspace
 * itself. The same applies to a workspace `lumen seed` wrote and nobody has
 * joined yet. A slug in use any other way is `slug_taken`.
 */
async function createWorkspace(
  dependencies: PlatformAdminDependencies,
  caller: PlatformAdminCaller,
  input: { readonly slug: string; readonly name: string; readonly ownerAccountId: string | null },
): Promise<PlatformAdminOutcome<{ readonly created: boolean; readonly workspace: WorkspaceSummary }>> {
  const { db, logger } = dependencies
  const slug = slugSchema.safeParse(input.slug)
  const name = nameSchema.safeParse(input.name)

  if (!slug.success) {
    return refused('invalid_slug')
  }

  if (!name.success) {
    return refused('invalid_name')
  }

  // Checked first, so an unknown owner leaves no workspace behind.
  const owner = await findAccountForAdministration(db, input.ownerAccountId ?? caller.account.id)

  if (owner === null) {
    return refused('unknown_account')
  }

  const insertedId = await insertWorkspaceRecorded(db, caller, slug.data, name.data)
  const workspaceId = insertedId ?? (await findUnfinishedWorkspace(db, slug.data, name.data))

  if (workspaceId === null) {
    return refused('slug_taken')
  }

  const added = await addFirstOwner(dependencies, caller, workspaceId, owner.id)

  if (added !== null) {
    return refused(added)
  }

  logger.info('admin: workspace created', { workspaceId, ownerAccountId: owner.id, resumed: insertedId === null, by: caller.account.id })
  return ok({ created: insertedId !== null, workspace: { id: workspaceId, slug: slug.data, name: name.data } })
}

/** Inserts a workspace and its `workspace.created` entry in one transaction. Null when the slug is taken. */
async function insertWorkspaceRecorded(db: Database, caller: PlatformAdminCaller, slug: string, name: string): Promise<string | null> {
  return db.transaction(async (tx): Promise<string | null> => {
    const [created] = await tx
      .insert(workspace)
      .values({ id: randomUUID(), slug, name })
      .onConflictDoNothing({ target: workspace.slug })
      .returning({ id: workspace.id })

    if (created === undefined) {
      return null
    }

    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'workspace.created',
      actor: actorOf(caller),
      surface: caller.surface,
      workspaceId: created.id,
      targetId: created.id,
      details: { slug, name },
    })
    return created.id
  })
}

/**
 * The id of a workspace with this slug and name and no members: a create
 * that stopped before its owner was added, or one `lumen seed` wrote. Null for
 * a slug in use any other way. Reads only.
 */
async function findUnfinishedWorkspace(db: Database, slug: string, name: string): Promise<string | null> {
  const existing = await findWorkspaceBySlug(db, slug)

  if (existing === null || existing.name !== name || (await countMembersForAdministration(db, existing.id)) > 0) {
    return null
  }

  return existing.id
}

/** Adds the first owner through the plugin, which records `workspace.member_added`. Null when it worked, else why not. */
async function addFirstOwner(
  dependencies: PlatformAdminDependencies,
  caller: PlatformAdminCaller,
  workspaceId: string,
  ownerId: string,
): Promise<PlatformAdminRefusal | null> {
  const added = await dependencies.changes.addMember({ workspaceId, accountId: ownerId, role: 'owner' }, () => ({
    action: 'workspace.member_added',
    actor: actorOf(caller),
    surface: caller.surface,
    workspaceId,
    targetId: ownerId,
    details: { role: 'owner' },
  }))

  if (added.kind === 'done') {
    return null
  }

  switch (added.refusal) {
    // Someone else finished the same unfinished workspace at the same moment.
    case 'already_member':
      return 'slug_taken'
    // The account was deleted between the check and this call.
    case 'not_found':
      return 'unknown_account'
    default:
      throw new Error(`The organization plugin refused to add the first owner of workspace ${workspaceId}: ${added.refusal}`)
  }
}

/**
 * Renames a workspace. A direct write with its entry in one transaction: the
 * plugin's update call needs an owner's session in that workspace, and an
 * admin may have none. The row is locked, so `from` is the name that was
 * really there. The slug never changes, because it is in URLs. The same name
 * again changes nothing and records nothing.
 */
async function renameWorkspace(
  dependencies: PlatformAdminDependencies,
  caller: PlatformAdminCaller,
  slug: string,
  input: string,
): Promise<PlatformAdminOutcome<{ readonly renamed: boolean; readonly workspace: WorkspaceSummary }>> {
  const name = nameSchema.safeParse(input)

  if (!name.success) {
    return refused('invalid_name')
  }

  const result = await dependencies.db.transaction(async (tx) => {
    const [row] = await tx.select({ id: workspace.id, name: workspace.name }).from(workspace).where(eq(workspace.slug, slug)).for('update')

    if (row === undefined) {
      return null
    }

    if (row.name === name.data) {
      return { renamed: false, id: row.id }
    }

    await tx.update(workspace).set({ name: name.data }).where(eq(workspace.id, row.id))
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'workspace.renamed',
      actor: actorOf(caller),
      surface: caller.surface,
      workspaceId: row.id,
      targetId: row.id,
      details: { from: row.name, to: name.data },
    })
    return { renamed: true, id: row.id }
  })

  if (result === null) {
    return refused('not_found')
  }

  if (result.renamed) {
    dependencies.logger.info('admin: workspace renamed', { workspaceId: result.id, by: caller.account.id })
  }

  return ok({ renamed: result.renamed, workspace: { id: result.id, slug, name: name.data } })
}

/**
 * Gives an account a role in any workspace. A new member is added through
 * the plugin's system call, as `lumen member` does. An existing member's role
 * is changed with Lumen's own locked write, because the plugin's role change
 * needs an owner's session in that workspace (ADR-0005). The owner trigger
 * holds either way.
 */
async function setMemberRole(
  dependencies: PlatformAdminDependencies,
  caller: PlatformAdminCaller,
  slug: string,
  accountId: string,
  role: WorkspaceRole,
): Promise<PlatformAdminOutcome<SetRoleResult>> {
  const { db, changes, logger } = dependencies
  const target = await findWorkspaceBySlug(db, slug)

  if (target === null) {
    return refused('not_found')
  }

  const account = await findAccountForAdministration(db, accountId)

  if (account === null) {
    return refused('unknown_account')
  }

  const member = (await listMembersForAdministration(db, target.id)).find((candidate) => candidate.accountId === accountId)

  if (member !== undefined) {
    if (member.role === role) {
      return ok({ kind: 'unchanged', role })
    }

    const changed = await changeMemberRoleDirectly(
      dependencies,
      { accountId, workspaceId: target.id, memberId: member.memberId },
      role,
      { actor: actorOf(caller), surface: caller.surface },
    )

    switch (changed.kind) {
      case 'unchanged':
        return ok({ kind: 'unchanged', role })
      case 'changed':
        return ok({ kind: 'changed', from: changed.from, role })
      case 'last_owner':
        return refused('last_owner')
    }
  }

  const added = await changes.addMember({ workspaceId: target.id, accountId, role }, () => ({
    action: 'workspace.member_added',
    actor: actorOf(caller),
    surface: caller.surface,
    workspaceId: target.id,
    targetId: accountId,
    details: { role },
  }))

  if (added.kind === 'refused') {
    // The first member of a workspace must be an owner (migration 0003).
    if (added.refusal === 'last_owner') {
      return refused('last_owner')
    }

    if (added.refusal === 'not_found') {
      return refused('unknown_account')
    }

    // Added by someone else between the read above and this call. Saying
    // "unchanged" would be wrong if they chose another role, so it is an error
    // the admin can retry.
    throw new Error(`The organization plugin refused to add account ${accountId} to workspace ${target.id}: ${added.refusal}`)
  }

  logger.info('admin: member added', { workspaceId: target.id, accountId, role, by: caller.account.id })
  return ok({ kind: 'added', role })
}
