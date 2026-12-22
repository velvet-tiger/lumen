import { z } from 'zod'

import { SIGN_IN_REFUSALS } from '../auth/signInPolicy.ts'
import { API_KEY_ROLES } from '../db/schema/apiKeys.ts'
import { AUDIT_ACTOR_KINDS, AUDIT_SURFACES } from '../db/schema/audit.ts'
import { OAUTH_ACCESS_LEVELS } from '../db/schema/oauth.ts'
import { revisionRedactionReasonSchema } from '../records/revisionRedaction.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'

const apiKeyRoleSchema = z.enum(API_KEY_ROLES)

/**
 * Every event the audit log records, and the shape of its details.
 *
 * Event types live here, not in the database, so a later phase (API keys and
 * OAuth grants in L2, record writes in L1) adds an entry to this registry and
 * nothing else. Each event names the kind of thing it is about, or null when
 * it is about nothing in particular.
 *
 * Details hold flat values only: strings, numbers, booleans and null. Email
 * addresses are allowed here (owner decision, VEL-519). The log stream carries
 * ids only.
 */

export { AUDIT_ACTOR_KINDS, AUDIT_SURFACES }

export type AuditSurface = (typeof AUDIT_SURFACES)[number]
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number]

export const auditSurfaceSchema = z.enum(AUDIT_SURFACES)

/** What an entry can be about. */
export const AUDIT_TARGET_TYPES = [
  'account',
  'session',
  'sign_in_invitation',
  'workspace',
  'workspace_invitation',
  'record',
  'record_link',
  'tag',
  'api_key',
  'oauth_connection',
  'attachment',
  'kelpie_connection',
  'contracting_entity',
  'external_ref',
  'extension_item',
] as const

export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number]

const email = z.string().min(1)

/** Why every session of an account was ended. The first two come from the session re-check. */
export const SESSIONS_ENDED_REASONS = ['domain_not_allowed', 'not_invited', 'access_revoked'] as const

const recordDetails = z.object({ type: z.string().min(1), revision: z.number().int().positive() }).strict()

/** What an external reference entry holds: its record, what kind of item it points at, and the revision the change made. */
const externalRefDetails = z
  .object({ recordId: z.string().min(1), provider: z.string().min(1), objectType: z.string().min(1), revision: z.number().int().positive() })
  .strict()

/** What an attachment entry holds: its record, and the file's size and type. Never its name. Flat, as every detail is. */
const attachmentDetails = z.object({ recordId: z.string().min(1), sizeBytes: z.number().int().nonnegative(), contentType: z.string().min(1) }).strict()

/** Which first-admin path an entry came from (VEL-652): `lumen bootstrap` or BOOTSTRAP_ADMIN_EMAIL. */
const bootstrapVia = z.enum(['bootstrap_command', 'bootstrap_setting'])

/** An extension's name for what happened, such as `shift_added` (VEL-762). */
export const EXTENSION_ACTION_PATTERN = /^[a-z][a-z0-9_]{0,49}$/u

const linkDetails = z.object({ kind: z.string().min(1), sourceId: z.string().min(1), targetId: z.string().min(1) }).strict()

export const AUDIT_EVENTS = {
  // Written by the database (migration 0005), in the same statement as the
  // account and session rows. The names there must match these.
  'auth.account_created': { target: 'account', details: z.object({}).strict() },
  'auth.signed_in': { target: 'session', details: z.object({ userAgent: z.string().nullable() }).strict() },

  // The attempted address is the actor's email.
  'auth.sign_in_refused': {
    target: null,
    details: z
      .object({ reason: z.enum(SIGN_IN_REFUSALS), hostedDomain: z.string().nullable(), action: z.string().min(1) })
      .strict(),
  },
  'auth.sessions_ended': {
    target: 'account',
    details: z.object({ reason: z.enum(SESSIONS_ENDED_REASONS), sessions: z.number().int().positive() }).strict(),
  },

  // Sign-in invitations: who may sign in at all.
  'invitation.created': { target: 'sign_in_invitation', details: z.object({ email }).strict() },
  'invitation.revoked': {
    target: 'sign_in_invitation',
    details: z.object({ email, sessionsEnded: z.number().int().nonnegative() }).strict(),
  },
  'invitation.reinstated': { target: 'sign_in_invitation', details: z.object({ email }).strict() },
  // An unused sign-in invitation, removed when the workspace invitation it was for was cancelled.
  'invitation.removed': { target: 'sign_in_invitation', details: z.object({ email }).strict() },

  'platform_admin.granted': { target: 'account', details: z.object({ email }).strict() },
  // `lumen bootstrap` or BOOTSTRAP_ADMIN_EMAIL marked an address to become a
  // platform admin when it next signs in. The grant itself is `platform_admin.granted`.
  'platform_admin.grant_pending': { target: 'sign_in_invitation', details: z.object({ email, via: bootstrapVia }).strict() },
  // A mark from BOOTSTRAP_ADMIN_EMAIL, dropped at sign-in because an admin had been granted since.
  'platform_admin.grant_withdrawn': { target: 'sign_in_invitation', details: z.object({ email, via: bootstrapVia }).strict() },

  'workspace.created': {
    target: 'workspace',
    details: z.object({ slug: z.string().min(1), name: z.string().min(1) }).strict(),
  },
  // The names before and after. The slug never changes, because it is in URLs.
  'workspace.renamed': {
    target: 'workspace',
    details: z.object({ from: z.string().min(1), to: z.string().min(1) }).strict(),
  },
  'workspace.invitation_created': {
    target: 'workspace_invitation',
    details: z.object({ email, role: workspaceRoleSchema }).strict(),
  },
  // `expired`: cancelled by Lumen so the address could be invited again.
  // `resent`: cancelled so a new invitation, with a fresh expiry, could replace it.
  'workspace.invitation_cancelled': {
    target: 'workspace_invitation',
    details: z.object({ email, reason: z.enum(['cancelled', 'expired', 'resent']) }).strict(),
  },
  'workspace.invitation_accepted': { target: 'workspace_invitation', details: z.object({ role: workspaceRoleSchema }).strict() },
  // The person invited said no. The actor is that person.
  'workspace.invitation_declined': {
    target: 'workspace_invitation',
    details: z.object({ email, role: workspaceRoleSchema }).strict(),
  },
  // Member events are about the account, which outlives the membership row.
  'workspace.member_added': { target: 'account', details: z.object({ role: workspaceRoleSchema }).strict() },
  'workspace.member_role_changed': {
    target: 'account',
    details: z.object({ from: workspaceRoleSchema, to: workspaceRoleSchema }).strict(),
  },
  'workspace.member_removed': { target: 'account', details: z.object({ role: workspaceRoleSchema }).strict() },

  // Record writes (VEL-526). The type and the revision the write made. Never
  // the title, the slug, the fields or the body: a slug is usually made from
  // the title, which can be a person's name, and this log outlives a hard
  // delete. The target id names the record. A deleted record's entry is in
  // the workspace it was in.
  'record.created': { target: 'record', details: recordDetails },
  'record.updated': { target: 'record', details: recordDetails },
  'record.archived': { target: 'record', details: recordDetails },
  'record.restored': { target: 'record', details: recordDetails },
  // A revert (VEL-527, ADR-0013): `revision` is the new revision the revert
  // made, `revertedFrom` the earlier one whose content it restored.
  'record.reverted': { target: 'record', details: recordDetails.extend({ revertedFrom: z.number().int().positive() }).strict() },
  // `links`: how many links touching the record the delete removed (ADR-0008).
  'record.deleted': { target: 'record', details: recordDetails.extend({ links: z.number().int().nonnegative() }).strict() },

  // A platform admin removed one revision's content (VEL-578, ADR-0021). The
  // target id names the record, and `revision` is the revision whose content
  // went. Never the content, nor its title or slug. The reason is one of a
  // fixed list.
  'record.revision_redacted': {
    target: 'record',
    details: z.object({ revision: z.number().int().positive(), reason: revisionRedactionReasonSchema }).strict(),
  },

  // A handbook Page moved in its workspace's tree (VEL-533, ADR-0012): the
  // revision the move made and the parent before and after, as ids, null
  // for the top of the tree. Never a title. The target id names the Page.
  'page.moved': {
    target: 'record',
    details: z
      .object({ revision: z.number().int().positive(), fromParentId: z.string().min(1).nullable(), toParentId: z.string().min(1).nullable() })
      .strict(),
  },

  // Links between records (VEL-528, ADR-0008). The kind and both ends' ids,
  // never a title or the note. The entry is in the source record's
  // workspace, which the link belongs to. The target id names the link.
  'link.created': { target: 'record_link', details: linkDetails },
  'link.deleted': { target: 'record_link', details: linkDetails },

  // Files on a record (VEL-530, ADR-0023). The target id names the
  // attachment; `recordId` names its record. The entry is in the record's
  // workspace. Like a record's title, the file name is left out: a person
  // typed it, and the log outlives the file. The bytes and the storage key
  // are never here either.
  'attachment.uploaded': { target: 'attachment', details: attachmentDetails },
  'attachment.deleted': { target: 'attachment', details: attachmentDetails },

  // External references on a record (VEL-557, ADR-0026). The target id names
  // the reference; `recordId` names its record, and `revision` the revision
  // the change made. The provider and object type say what kind of item it
  // points at. Never the outside id, the name or the summary: they come from
  // the outside system, and the log outlives the reference. A refresh is a
  // cache update, so it writes no entry.
  'external_ref.added': { target: 'external_ref', details: externalRefDetails },
  'external_ref.removed': { target: 'external_ref', details: externalRefDetails },

  // A change an instance's own extension made to one of its own tables
  // (VEL-762, ADR-0033). One event for every extension, so this registry
  // stays closed. `extension` is its namespace, `action` its own word for the
  // change, and the target id names the item. Nothing else about the item.
  'extension.changed': {
    target: 'extension_item',
    details: z.object({ extension: z.string().min(1), action: z.string().regex(EXTENSION_ACTION_PATTERN) }).strict(),
  },

  // A workspace's tags (VEL-529, ADR-0009). Nothing but the target id, which
  // names the tag: like a record's title, a tag's name is left out of the log.
  // Putting a tag on a record, or taking it off, is a `record.updated`.
  'tag.created': { target: 'tag', details: z.object({}).strict() },
  'tag.renamed': { target: 'tag', details: z.object({}).strict() },
  'tag.archived': { target: 'tag', details: z.object({}).strict() },
  'tag.restored': { target: 'tag', details: z.object({}).strict() },
  'tag.deleted': { target: 'tag', details: z.object({}).strict() },

  // The organisation's contracting entities (VEL-601, ADR-0025). A platform
  // admin, or `lumen seed` as operator, changes them. Not in a workspace. The
  // target id names the entry; `key`, which never changes, says which it is.
  // Never the name.
  'contracting_entity.created': { target: 'contracting_entity', details: z.object({ key: z.string().min(1) }).strict() },
  'contracting_entity.renamed': { target: 'contracting_entity', details: z.object({ key: z.string().min(1) }).strict() },
  'contracting_entity.archived': { target: 'contracting_entity', details: z.object({ key: z.string().min(1) }).strict() },
  'contracting_entity.restored': { target: 'contracting_entity', details: z.object({ key: z.string().min(1) }).strict() },

  // Workspace API keys (VEL-542). The target id is the key's id. The log never
  // holds the secret, the key's name or its hash, only the role, which is what
  // a reader needs to tell what the key could do.
  'api_key.created': { target: 'api_key', details: z.object({ role: apiKeyRoleSchema }).strict() },
  'api_key.revoked': { target: 'api_key', details: z.object({}).strict() },
  // The first request that a key authenticates. Written once per key, in the
  // same statement that sets `first_used_at` (services/apiKeys.ts).
  'api_key.first_used': { target: 'api_key', details: z.object({}).strict() },

  // MCP clients connected with OAuth (VEL-550, ADR-0019). The target id is the
  // connection's id, the person's approval of one client. Details hold the
  // client's id and, for an approval, the workspace ids ticked (comma-separated:
  // details hold flat values only) and the access level. Never a token.
  'oauth_grant.approved': {
    target: 'oauth_connection',
    details: z.object({ clientId: z.string().min(1), workspaceIds: z.string().min(1), access: z.enum(OAUTH_ACCESS_LEVELS) }).strict(),
  },
  // Each approval is its own connection, revoked on its own by its person (ADR-0019).
  'oauth_grant.revoked': {
    target: 'oauth_connection',
    details: z.object({ clientId: z.string().min(1), reason: z.enum(['revoked']) }).strict(),
  },
  // The first request a token of the connection authenticates. Written once per connection.
  'oauth_grant.first_used': { target: 'oauth_connection', details: z.object({ clientId: z.string().min(1) }).strict() },

  // A workspace's Kelpie Cloud connection (VEL-556, ADR-0024). The target id is
  // the workspace's id, one connection per workspace. Details name what changed,
  // never the key, its last four characters or the Kelpie workspace's name.
  'kelpie_connection.connected': { target: 'kelpie_connection', details: z.object({}).strict() },
  'kelpie_connection.changed': {
    target: 'kelpie_connection',
    details: z.object({ baseUrlChanged: z.boolean(), keyReplaced: z.boolean() }).strict(),
  },
  'kelpie_connection.removed': { target: 'kelpie_connection', details: z.object({}).strict() },
  // Lumen's webhook in Kelpie (VEL-562, ADR-0028). Details hold Kelpie's id for
  // the webhook, never its secret. A removal says why: the key or address
  // changed, the workspace was disconnected, or a working check found Kelpie no
  // longer has it, it points at an old Lumen address, or its secret will not open.
  'kelpie_connection.webhook_registered': { target: 'kelpie_connection', details: z.object({ kelpieWebhookId: z.string().min(1) }).strict() },
  'kelpie_connection.webhook_removed': {
    target: 'kelpie_connection',
    details: z.object({ kelpieWebhookId: z.string().min(1), reason: z.enum(['connection_changed', 'disconnected', 'not_in_kelpie', 'address_changed', 'secret_unreadable']) }).strict(),
  },

  // A credential went over its request or write limit (VEL-549). The actor is
  // the credential. Written once per credential, per limit, per one-minute
  // window, on the first refused request, not on every refusal
  // (rateLimit/rateLimitRefusal.ts). The log has a line for each refusal.
  'rate_limit.exceeded': { target: null, details: z.object({ limit: z.enum(['request', 'write']) }).strict() },
} as const satisfies Readonly<
  Record<string, { readonly target: AuditTargetType | null; readonly details: z.ZodObject<Record<string, z.ZodType<AuditDetailValue>>> }>
>

/** The only kinds of value a detail may hold. */
export type AuditDetailValue = string | number | boolean | null

export type AuditAction = keyof typeof AUDIT_EVENTS

/** The actions the database writes itself. The UI and services never record these. */
export const DATABASE_RECORDED_ACTIONS = ['auth.account_created', 'auth.signed_in'] as const satisfies readonly AuditAction[]

type DatabaseRecordedAction = (typeof DATABASE_RECORDED_ACTIONS)[number]

/** An action Lumen's code records. */
export type RecordedAuditAction = Exclude<AuditAction, DatabaseRecordedAction>

export type AuditDetails<Action extends AuditAction> = z.input<(typeof AUDIT_EVENTS)[Action]['details']>

/** Who acted. Each kind matches one in `AUDIT_ACTOR_KINDS`, which the database checks. */
export type AuditActor =
  | { readonly kind: 'account'; readonly accountId: string; readonly email: string }
  /** A person's API key (VEL-542, ADR-0015). It acts for its person, whose id is recorded; the key's address is not. */
  | { readonly kind: 'api_key'; readonly keyId: string; readonly accountId: string }
  /** An MCP client acting through a person's approval (VEL-550, ADR-0019). The connection id is the credential. */
  | { readonly kind: 'oauth_grant'; readonly connectionId: string; readonly accountId: string }
  /** Someone at the command line. The `make` commands have no account. */
  | { readonly kind: 'operator' }
  /** Nobody signed in, such as a refused sign-in. The email is the address tried, if any. */
  | { readonly kind: 'anonymous'; readonly email: string | null }

type TargetIdFor<Action extends AuditAction> = (typeof AUDIT_EVENTS)[Action]['target'] extends null ? null : string

/** One entry, as a service hands it over. The action decides the details and whether there is a target. */
export type AuditEntry = {
  readonly [Action in RecordedAuditAction]: {
    readonly action: Action
    readonly actor: AuditActor
    readonly surface: AuditSurface
    /** Null for a platform-level event. */
    readonly workspaceId: string | null
    readonly targetId: TargetIdFor<Action>
    readonly details: AuditDetails<Action>
    readonly ipAddress?: string | null
  }
}[RecordedAuditAction]
