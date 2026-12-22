import type { AuditActor, AuditSurface } from './audit/events.ts'
import type { SignedInAccount } from './services/session.ts'
import type { OAuthAccessLevel } from './db/schema/index.ts'
import type { WorkspaceRole } from './workspaceRole.ts'

/**
 * Who is making a request: a signed-in person, one of that person's API keys
 * (VEL-542, ADR-0015), or an MCP client acting through the person's approval
 * (VEL-550, ADR-0019).
 *
 * A key acts for the person it belongs to. It reaches the workspaces that
 * person is in, at the lower of its own role and the person's role in each. An
 * OAuth grant does the same, but only in the workspaces the person ticked
 * when they approved the client. Every service that changes or reads records
 * takes an `Actor`, so one check decides what each kind may do. The workspace
 * scope (`db/workspaceScope.ts`) is the only place that decides which
 * workspaces an actor reaches.
 */

/** An API key the request has proved. `role` is the key's ceiling, never more than the person has. */
export interface ApiKeyPrincipal {
  readonly keyId: string
  /** The person the key acts for. */
  readonly accountId: string
  /** Editor or viewer. Owners never hold a key role. */
  readonly role: WorkspaceRole
}

/**
 * An MCP client's access token the request has proved, through the live
 * approval (connection) it was issued under. `access` is the lower of what
 * the person approved and what the token's scopes carry: `write` needs both.
 */
export interface OAuthGrantPrincipal {
  /** The approval the token acts through. Revoking it stops the token. */
  readonly connectionId: string
  /** The person who approved the client. */
  readonly accountId: string
  /** The OAuth client's id. */
  readonly clientId: string
  readonly access: OAuthAccessLevel
}

export type Actor =
  | { readonly kind: 'account'; readonly account: SignedInAccount }
  | { readonly kind: 'api_key'; readonly key: ApiKeyPrincipal }
  | { readonly kind: 'oauth_grant'; readonly grant: OAuthGrantPrincipal }

/** An actor and the surface its request came from, which the audit log records. */
export interface Caller {
  readonly actor: Actor
  readonly surface: AuditSurface
}

/** The person an actor acts for. A key or a grant acts for its own person. */
export function accountIdOf(actor: Actor): string {
  switch (actor.kind) {
    case 'account':
      return actor.account.id
    case 'api_key':
      return actor.key.accountId
    case 'oauth_grant':
      return actor.grant.accountId
  }
}

/**
 * The credential's id: the key's id for a key, the connection's id for an
 * OAuth grant, or null for a person signed in through the UI. Only for logs,
 * provenance and idempotency, never for a permission check.
 */
export function credentialIdOf(actor: Actor): string | null {
  switch (actor.kind) {
    case 'account':
      return null
    case 'api_key':
      return actor.key.keyId
    case 'oauth_grant':
      return actor.grant.connectionId
  }
}

/** The credential's id, or the account's id for a person. Only for logs and `by` fields, never for a permission check. */
export function actorId(actor: Actor): string {
  return credentialIdOf(actor) ?? accountIdOf(actor)
}

export function auditActorOf(actor: Actor): AuditActor {
  switch (actor.kind) {
    case 'account':
      return { kind: 'account', accountId: actor.account.id, email: actor.account.email }
    case 'api_key':
      return { kind: 'api_key', keyId: actor.key.keyId, accountId: actor.key.accountId }
    case 'oauth_grant':
      return { kind: 'oauth_grant', connectionId: actor.grant.connectionId, accountId: actor.grant.accountId }
  }
}

/** The provenance columns a revision stores for an actor (ADR-0013). */
export function revisionActorOf(actor: Actor): {
  readonly actorKind: Actor['kind']
  readonly actorAccountId: string
  readonly actorCredentialId: string | null
} {
  return { actorKind: actor.kind, actorAccountId: accountIdOf(actor), actorCredentialId: credentialIdOf(actor) }
}
