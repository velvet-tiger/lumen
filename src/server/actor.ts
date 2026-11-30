import type { AuditActor, AuditSurface } from './audit/events.ts'
import type { SignedInAccount } from './services/session.ts'
import type { WorkspaceRole } from './workspaceRole.ts'

/**
 * Who is making a request: a signed-in person, or one of that person's API keys
 * (LIT-36, ADR-0015).
 *
 * A key acts for the person it belongs to. It reaches the workspaces that
 * person is in, at the lower of its own role and the person's role in each. Every
 * service that changes or reads records takes an `Actor`, so one check decides
 * what either kind may do. The workspace scope (`db/workspaceScope.ts`) is the
 * only place that decides which workspaces an actor reaches.
 */

/** An API key the request has proved. `role` is the key's ceiling, never more than the person has. */
export interface ApiKeyPrincipal {
  readonly keyId: string
  /** The person the key acts for. */
  readonly accountId: string
  /** Editor or viewer. Owners never hold a key role. */
  readonly role: WorkspaceRole
}

export type Actor =
  | { readonly kind: 'account'; readonly account: SignedInAccount }
  | { readonly kind: 'api_key'; readonly key: ApiKeyPrincipal }

/** An actor and the surface its request came from, which the audit log records. */
export interface Caller {
  readonly actor: Actor
  readonly surface: AuditSurface
}

/** The person an actor acts for. A key acts for its own person. */
export function accountIdOf(actor: Actor): string {
  return actor.kind === 'account' ? actor.account.id : actor.key.accountId
}

/** The key's id for a key, or the account's id for a person. Only for logs and `by` fields, never for a permission check. */
export function actorId(actor: Actor): string {
  return actor.kind === 'account' ? actor.account.id : actor.key.keyId
}

export function auditActorOf(actor: Actor): AuditActor {
  return actor.kind === 'account'
    ? { kind: 'account', accountId: actor.account.id, email: actor.account.email }
    : { kind: 'api_key', keyId: actor.key.keyId, accountId: actor.key.accountId }
}

/** The provenance columns a revision stores for an actor (ADR-0013). */
export function revisionActorOf(actor: Actor): {
  readonly actorKind: 'account' | 'api_key'
  readonly actorAccountId: string
  readonly actorCredentialId: string | null
} {
  return actor.kind === 'account'
    ? { actorKind: 'account', actorAccountId: actor.account.id, actorCredentialId: null }
    : { actorKind: 'api_key', actorAccountId: actor.key.accountId, actorCredentialId: actor.key.keyId }
}
