import { and, eq, inArray, isNotNull, isNull, not, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import { z } from 'zod'

import type { Actor, ApiKeyPrincipal, OAuthGrantPrincipal } from '../actor.ts'
import type { EditorOnlyStatus } from '../records/recordTypes.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import type { DatabaseExecutor } from './connection.ts'
import {
  API_KEY_ROLES,
  attachment,
  auditEntry,
  apiKeyTable,
  externalRef,
  idempotencyKey,
  kelpieConnection,
  kelpieWebhookDelivery,
  oauthConnection,
  oauthConnectionWorkspace,
  pageTree,
  record,
  recordLink,
  recordLinkChange,
  recordRevision,
  recordTag,
  tag,
  workspace,
  workspaceInvitation,
  workspaceMember,
} from './schema/index.ts'
import type { ApiKeyRole, OAuthAccessLevel } from './schema/index.ts'

/**
 * Workspace isolation, in one place (plan §3).
 *
 * A caller's scope is the workspaces they are a member of, with their role in
 * each. Every query on a workspace-owned table takes its workspace condition
 * from `withinScope`, so a row in a workspace the caller cannot reach is never
 * read. Callers answer "not found" for such a workspace, the same as for one
 * that does not exist.
 *
 * A record in a status its type keeps for editors, such as a draft page, is
 * outside a viewer's scope too (ADR-0011): `withinScope` on `record` leaves it
 * out for a caller whose role in its workspace is viewer.
 *
 * Persons follow the same scope as every other record (ADR-0031).
 *
 * Each exception to that rule is here too, named for what it lets through:
 * the ends of a visible record's links
 * (one record's, or the links into several for the coverage view), the link
 * changes touching a visible record, and invitations addressed to the caller.
 *
 * Two kinds of read sit outside `withinScope` elsewhere.
 *
 * The `…ForPlatformAdmin` reads (`findRecordForPlatformAdmin`,
 * `countLinksForPlatformAdmin`, `hasChildPagesForPlatformAdmin`,
 * `listLinksFromOthersForPlatformAdmin`, and the record lock taken for the
 * delete) serve the platform admin's hard delete (ADR-0005), which needs no
 * membership. The record service runs them only after it has checked that
 * the caller is a platform admin, and checks that again inside the delete's
 * transaction.
 *
 * `idempotency_key` (`db/idempotencyKeyReads.ts`, ADR-0018) is read by key. A key is read by the credential
 * that sent it and the key itself, so a caller only ever reads their own
 * credential's rows. The record a replay answers with is then read through
 * the scope, so a key never shows a record the caller cannot reach.
 *
 * The Kelpie webhook path (VEL-562, ADR-0028) has no caller: Kelpie signs
 * each delivery, and the signature is the credential. The route reads one
 * workspace's Kelpie connection by the workspace id in its path, to check
 * the signature, and records the delivery's id in that workspace
 * (`services/kelpieWebhooks.ts`). The refresh job it queues updates the
 * snapshots of that one workspace's references to one outside item
 * (`db/externalRefWrites.ts`, `refreshExternalRefsOfItem`). Every one of
 * these queries names the workspace id. None reads a record.
 *
 * The attachment orphan sweep (`jobs/attachmentOrphanSweep.ts`, ADR-0023)
 * reads every attachment's storage key, in every workspace, to tell which
 * stored objects no row names. It is a job with no caller, and it reads keys
 * only, never a file name or a record.
 *
 * An instance's own tables are not core's, so `withinScope` does not take
 * them. A query on one gets its workspace condition from
 * `withinExtensionWorkspace`, and only `db/extensionData.ts` runs such a query
 * (VEL-762, ADR-0033).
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
export const WORKSPACE_OWNED_TABLES = [
  workspaceMember,
  workspaceInvitation,
  auditEntry,
  record,
  recordLink,
  tag,
  recordTag,
  pageTree,
  recordRevision,
  recordLinkChange,
  attachment,
  // Read by credential and key, never by workspace: a replay then reads its record through the caller's scope.
  idempotencyKey,
  // Read by connection, never by workspace: it narrows what a connection reaches (ADR-0019), in `grantWorkspaceRows`.
  oauthConnectionWorkspace,
  // One Kelpie connection per workspace (VEL-556). Only owners reach it, through the service.
  kelpieConnection,
  // A record's external references (VEL-557, ADR-0026). Read after the record itself, through the scope.
  externalRef,
  // Kelpie webhook deliveries already accepted (VEL-562, ADR-0028). Written and purged by the webhook path, which has no caller.
  kelpieWebhookDelivery,
] as const

export type WorkspaceOwnedTable = (typeof WORKSPACE_OWNED_TABLES)[number]

export interface ScopedWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly role: WorkspaceRole
}

export interface WorkspaceScope {
  /** In name order. A key's scope holds its person's workspaces, or nothing once it is revoked (ADR-0015). */
  readonly workspaces: readonly ScopedWorkspace[]
  /**
   * The statuses only editors and owners see, from the type registry
   * (`editorOnlyStatusesOf`). Null: the scope was loaded without them, so it
   * cannot read records, and `withinScope` on `record` throws rather than
   * show a viewer a draft.
   */
  readonly editorOnlyStatuses: readonly EditorOnlyStatus[] | null
}

/**
 * Reads what the actor reaches. Changes nothing. A person reaches each workspace
 * they are a member of. A key reaches every workspace its person is in, at the
 * lower of its own role and the person's role there (ADR-0015), while it is
 * enabled. Both come from the rows here, so a revoked key, or a person removed
 * from a workspace, reaches less on the next read. A service that reads records
 * passes the registry's editor-only statuses; one that never does leaves them out.
 */
export async function loadWorkspaceScope(
  db: DatabaseExecutor,
  actor: Actor,
  editorOnlyStatuses: readonly EditorOnlyStatus[] | null = null,
): Promise<WorkspaceScope> {
  return scopeOf(await actorWorkspaceRows(db, actor), editorOnlyStatuses)
}

function actorWorkspaceRows(db: DatabaseExecutor, actor: Actor): Promise<readonly ScopeRow[]> {
  switch (actor.kind) {
    case 'account':
      return memberWorkspaceRows(db, actor.account.id)
    case 'api_key':
      return keyWorkspaceRows(db, actor.key)
    case 'oauth_grant':
      return grantWorkspaceRows(db, actor.grant)
  }
}

/**
 * The workspaces a person is a member of, for services that only ask which
 * workspaces an account reaches (the audit log's reach).
 */
export async function loadAccountWorkspaceScope(
  db: DatabaseExecutor,
  accountId: string,
  editorOnlyStatuses: readonly EditorOnlyStatus[] | null = null,
): Promise<WorkspaceScope> {
  return scopeOf(await memberWorkspaceRows(db, accountId), editorOnlyStatuses)
}

interface ScopeRow {
  readonly id: string
  readonly slug: string
  readonly name: string
  /** Null only for a key whose creating transaction has not committed (VEL-542). Such a row reaches nothing. */
  readonly role: string | null
}

function memberWorkspaceRows(db: DatabaseExecutor, accountId: string): Promise<readonly ScopeRow[]> {
  return db
    .select({ id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspaceMember.role })
    .from(workspaceMember)
    .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .where(eq(workspaceMember.userId, accountId))
    .orderBy(workspace.name)
}

/**
 * What a key gives in a workspace where its person has `memberRole`: the lower of
 * the two, so a key never grants more than its person has there (ADR-0015). An
 * OAuth grant uses the same rule with its approval's ceiling (ADR-0019).
 */
export function roleWithinKey(memberRole: WorkspaceRole, keyRole: ApiKeyRole): WorkspaceRole {
  return ROLE_RANK[keyRole] < ROLE_RANK[memberRole] ? keyRole : memberRole
}

const ROLE_RANK: Readonly<Record<WorkspaceRole, number>> = { viewer: 1, editor: 2, owner: 3 }

const apiKeyRoleSchema = z.enum(API_KEY_ROLES)

/**
 * A key reaches every workspace its person is in, at `roleWithinKey` of the key's
 * role and the person's role there. A key that is disabled, or has no role, reaches
 * nothing, so a revoked key stops at its next read.
 */
async function keyWorkspaceRows(db: DatabaseExecutor, key: ApiKeyPrincipal): Promise<readonly ScopeRow[]> {
  const [keyRow] = await db
    .select({ role: apiKeyTable.role })
    .from(apiKeyTable)
    .where(and(eq(apiKeyTable.id, key.keyId), eq(apiKeyTable.accountId, key.accountId), eq(apiKeyTable.enabled, true)))

  if (keyRow === undefined || keyRow.role === null) {
    return []
  }

  const keyRole = apiKeyRoleSchema.parse(keyRow.role)
  const memberships = await memberWorkspaceRows(db, key.accountId)

  return memberships.map((row) => ({
    ...row,
    role: row.role === null ? null : roleWithinKey(workspaceRoleSchema.parse(row.role), keyRole),
  }))
}

/**
 * The role ceiling an OAuth approval gives (ADR-0019): read access acts as a
 * viewer, write access as an editor. Never owner. Pure.
 */
export function oauthRoleCeiling(access: OAuthAccessLevel): ApiKeyRole {
  return access === 'write' ? 'editor' : 'viewer'
}

/**
 * An OAuth grant reaches only the workspaces ticked on its connection that its
 * person is still a member of, at `roleWithinKey` of the person's role there
 * and the approval's ceiling. A connection that is revoked, or belongs to
 * someone else, reaches nothing, so revoking stops the client at its next read.
 * The person's membership is read each time, so removing them from a ticked
 * workspace takes that workspace away at once.
 */
async function grantWorkspaceRows(db: DatabaseExecutor, grant: OAuthGrantPrincipal): Promise<readonly ScopeRow[]> {
  const [connectionRow] = await db
    .select({ id: oauthConnection.id })
    .from(oauthConnection)
    .where(
      and(
        eq(oauthConnection.id, grant.connectionId),
        eq(oauthConnection.accountId, grant.accountId),
        eq(oauthConnection.clientId, grant.clientId),
        isNull(oauthConnection.revokedAt),
      ),
    )

  if (connectionRow === undefined) {
    return []
  }

  const ceiling = oauthRoleCeiling(grant.access)
  const rows = await db
    .select({ id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspaceMember.role })
    .from(workspaceMember)
    .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .innerJoin(
      oauthConnectionWorkspace,
      and(eq(oauthConnectionWorkspace.workspaceId, workspaceMember.workspaceId), eq(oauthConnectionWorkspace.connectionId, grant.connectionId)),
    )
    .where(eq(workspaceMember.userId, grant.accountId))
    .orderBy(workspace.name)

  return rows.map((row) => ({ ...row, role: roleWithinKey(workspaceRoleSchema.parse(row.role), ceiling) }))
}

function scopeOf(rows: readonly ScopeRow[], editorOnlyStatuses: readonly EditorOnlyStatus[] | null): WorkspaceScope {
  return {
    // The database allows only Lumen's roles, so a parse failure here means
    // the constraint is missing: fail loudly rather than guess a role.
    workspaces: rows.flatMap((row) => (row.role === null ? [] : [{ ...row, role: workspaceRoleSchema.parse(row.role) }])),
    editorOnlyStatuses,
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
  if (table === record && scope.editorOnlyStatuses === null) {
    throw new Error('withinScope: this scope was loaded without the editor-only statuses, so it cannot read records')
  }

  const reachable = scope.workspaces.map((candidate) => candidate.id)

  if (reachable.length === 0 || (workspaceId !== undefined && !reachable.includes(workspaceId))) {
    return sql`false`
  }

  const inScope = inArray(table.workspaceId, reachable)
  const condition = workspaceId === undefined ? inScope : (and(inScope, eq(table.workspaceId, workspaceId)) ?? inScope)

  return table === record ? (and(condition, notEditorOnlyForViewer(scope)) ?? condition) : condition
}

/**
 * Leaves out, in each workspace where the caller is a viewer, every record in
 * one of its type's editor-only statuses (ADR-0011). The condition is part of
 * the one statement that reads the record, so a status change cannot slip
 * between a check and the read. A platform admin gets no other view.
 */
function notEditorOnlyForViewer(scope: WorkspaceScope): SQL | undefined {
  const viewerWorkspaces = scope.workspaces.filter((candidate) => candidate.role === 'viewer').map((candidate) => candidate.id)

  const statuses = scope.editorOnlyStatuses ?? []

  if (viewerWorkspaces.length === 0 || statuses.length === 0) {
    return undefined
  }

  const editorOnly = or(...statuses.map((entry) => and(eq(record.type, entry.type), eq(record.status, entry.status))))

  return sql`not (${inArray(record.workspaceId, viewerWorkspaces)} and ${editorOnly})`
}

/**
 * For revisions read joined to their record (ADR-0013): true for a revision a
 * viewer may not see, because the record was in one of its type's
 * editor-only statuses when the revision was made, such as a Page's draft.
 * Only in the workspaces where the caller is a viewer (ADR-0011). A query
 * lists `not` this and counts this, in the statement that reads the rows,
 * after `withinScope` on both tables.
 */
export function revisionEditorOnlyForViewer(scope: WorkspaceScope): SQL {
  const viewerWorkspaces = scope.workspaces.filter((candidate) => candidate.role === 'viewer').map((candidate) => candidate.id)
  const statuses = scope.editorOnlyStatuses ?? []

  if (viewerWorkspaces.length === 0 || statuses.length === 0) {
    return sql`false`
  }

  const editorOnly = or(...statuses.map((entry) => and(eq(record.type, entry.type), eq(recordRevision.status, entry.status))))

  return sql`(${inArray(recordRevision.workspaceId, viewerWorkspaces)} and ${editorOnly})`
}

/** One of an instance's own tables whose rows belong to a workspace. Start-up checks that the column is NOT NULL and references `workspace` (VEL-762). */
export type ExtensionTable = PgTable & { readonly workspaceId: PgColumn }

/**
 * The condition on every statement an extension runs on one of its own tables
 * (VEL-762, ADR-0033): rows in this one workspace, which core has already
 * found in the caller's scope, and the extension's own `where` within them.
 *
 * The parentheses matter. Drizzle's `and()` does not add them around a raw
 * condition, and `workspace_id = $1 and a or b` reads every workspace.
 */
export function withinExtensionWorkspace(workspace: Pick<ScopedWorkspace, 'id'>, table: ExtensionTable, where?: SQL): SQL {
  const inWorkspace = eq(table.workspaceId, workspace.id)

  return where === undefined ? inWorkspace : sql`(${inWorkspace} and (${where}))`
}

/** A record a scoped read gave back to this caller: its id, its workspace and its owner. */
export interface VisibleRecord {
  readonly id: string
  readonly workspaceId: string
  readonly ownerId: string | null
}

function isInScope(scope: WorkspaceScope, workspaceId: string): boolean {
  return scope.workspaces.some((candidate) => candidate.id === workspaceId)
}

/**
 * The ends of a visible record's links (plan §5.4, ADR-0008): a caller who
 * can see a record may learn, for each link touching it, which workspace
 * the record at the far end is in, even one outside their scope. A query
 * under this condition may read a far end's id, type and workspace, and the
 * link row itself. Nothing else about a far end: its title, status and
 * fields are read with `withinScope`, so a far end outside the scope is
 * shown as a restricted record in its workspace.
 *
 * Matches nothing unless `seen` is in the caller's scope, so the caller
 * must have read it through `withinScope` first.
 *
 * - `linksTouching`: links from or to `seen`, on `record_link`.
 * - `ownerOf`: `seen`'s owner, on `record`.
 * - `ownedBy`: the records that name `seen` as their owner, on `record`.
 */
export function linksTouching(scope: WorkspaceScope, seen: VisibleRecord): SQL {
  return isInScope(scope, seen.workspaceId) ? (or(eq(recordLink.sourceId, seen.id), eq(recordLink.targetId, seen.id)) ?? sql`false`) : sql`false`
}

/**
 * The links into any of several visible records, on `record_link`: the
 * same exception as `linksTouching`, read in one statement for the coverage
 * view (VEL-567, decision 131). A query under this condition may read the
 * link row and its source's id, type and workspace, nothing else. The
 * source's title, status and fields are read with `withinScope`, so a source
 * outside the scope is counted as a restricted reference.
 *
 * Only records in the caller's scope count as `seen`: the rest are dropped,
 * so a record the caller never read through `withinScope` opens nothing.
 */
export function linksIntoAny(scope: WorkspaceScope, seen: readonly VisibleRecord[]): SQL {
  const ids = seen.filter((candidate) => isInScope(scope, candidate.workspaceId)).map((candidate) => candidate.id)

  return ids.length === 0 ? sql`false` : inArray(recordLink.targetId, ids)
}

/**
 * The link changes touching a visible record (VEL-581, ADR-0018), on
 * `record_link_change`: the same exception as `linksTouching`, for links
 * that were made or removed. A row for a link from another record is in that
 * record's workspace, which may be outside the caller's scope. A query under
 * this condition may read the row and its far end's id, type and workspace,
 * as for a link. The far end's title, status and fields are read with
 * `withinScope`, so a far end outside the scope shows as restricted. Whether
 * the row's provenance is shown is the service's rule: it belongs to the
 * link's source.
 *
 * Matches nothing unless `seen` is in the caller's scope.
 */
export function linkChangesTouching(scope: WorkspaceScope, seen: VisibleRecord): SQL {
  return isInScope(scope, seen.workspaceId)
    ? (or(eq(recordLinkChange.recordId, seen.id), eq(recordLinkChange.targetId, seen.id)) ?? sql`false`)
    : sql`false`
}

/**
 * For a far end read under the exceptions above: leaves out a record in a
 * workspace the caller reaches that `withinScope` would not give them, such
 * as a draft page a viewer cannot see (ADR-0011). Shown as restricted, it
 * would tell them it exists. A far end in a workspace they cannot reach
 * still comes back, to be shown restricted (ADR-0008). In SQL, so a list's
 * limit counts only the ends that are shown.
 */
export function farEndNotHiddenInScope(scope: WorkspaceScope): SQL {
  const reachable = scope.workspaces.map((candidate) => candidate.id)

  if (reachable.length === 0) {
    return sql`true`
  }

  return or(withinScope(scope, record), not(inArray(record.workspaceId, reachable))) ?? sql`true`
}

/**
 * For a far end read under the exceptions above: only a record in a
 * workspace the caller cannot reach, which shows as a restricted reference.
 * A record hidden in a workspace they reach, such as a draft a viewer cannot
 * see, is left out too, as `farEndNotHiddenInScope` does, so its existence is
 * never told (ADR-0011). Lets the coverage view count restricted references
 * apart from the records it reads (VEL-567).
 */
export function farEndOutsideScope(scope: WorkspaceScope): SQL {
  const reachable = scope.workspaces.map((candidate) => candidate.id)

  return reachable.length === 0 ? sql`true` : not(inArray(record.workspaceId, reachable))
}

/**
 * For a link change's far end, joined with a left join so a far end that no
 * longer exists comes back with a null id (VEL-581). Leaves out a far end
 * hidden in the caller's own workspace, as `farEndNotHiddenInScope` does.
 *
 * A far end that no longer exists is shown only to a caller who is editor or
 * owner in every workspace their scope reaches, by effective role, so a key
 * acting as a viewer counts as a viewer. A viewer role anywhere leaves it
 * out. A deleted record keeps no status or workspace here, so Lumen cannot
 * tell whether the caller could have seen it, such as a hard-deleted draft
 * page in a workspace where they are a viewer (ADR-0011). What holds: such a
 * caller sees every record, drafts included, in each workspace they reach, so
 * a deleted far end they could not have seen in full was in a workspace they
 * do not reach, where it would have shown as restricted. In SQL, so a page's
 * limit counts only the changes that are shown.
 */
export function linkChangeFarEndShown(scope: WorkspaceScope): SQL {
  const hiddenOk = farEndNotHiddenInScope(scope)
  const viewerSomewhere = scope.workspaces.some((candidate) => candidate.role === 'viewer')

  if (viewerSomewhere) {
    return and(isNotNull(record.id), hiddenOk) ?? sql`false`
  }

  return or(isNull(record.id), hiddenOk) ?? sql`true`
}

export function ownerOf(scope: WorkspaceScope, seen: VisibleRecord): SQL {
  return isInScope(scope, seen.workspaceId) && seen.ownerId !== null ? eq(record.id, seen.ownerId) : sql`false`
}

export function ownedBy(scope: WorkspaceScope, seen: VisibleRecord): SQL {
  return isInScope(scope, seen.workspaceId) ? eq(record.ownerId, seen.id) : sql`false`
}

/**
 * The last exception to membership scope: a person may see an invitation
 * addressed to them before they are a member, so they can accept it. The
 * address must be normalised. Nobody else's invitations match.
 */
export function invitationAddressedTo(email: string): SQL {
  return eq(workspaceInvitation.email, email)
}
