import type { AuditActor, AuditSurface } from './audit/events.ts'
import type { SignedInAccount } from './services/session.ts'
import type { WorkspaceRole } from './workspaceRole.ts'

/**
 * Who is making a request (LIT-36): a signed-in person, or a workspace API key.
 *
 * A key acts for its own workspace, with the role it was created with. Every
 * service that changes or reads records takes an `Actor`, so one check decides
 * what either kind may do. The workspace scope (`db/workspaceScope.ts`) is the
 * only place that decides which workspaces an actor reaches.
 */

/** A workspace API key the request has proved. Its role is fixed at creation. */
export interface ApiKeyPrincipal {
  readonly keyId: string
  readonly workspaceId: string
  /** Editor or viewer. Owners never hold keys. */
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

/** The account id, or null for a key. Use `actorId` where either kind is fine. */
export function accountIdOf(actor: Actor): string | null {
  return actor.kind === 'account' ? actor.account.id : null
}

/** The account id or the key id. Only for logs and for `by` fields, never for a permission check. */
export function actorId(actor: Actor): string {
  return actor.kind === 'account' ? actor.account.id : actor.key.keyId
}

export function auditActorOf(actor: Actor): AuditActor {
  return actor.kind === 'account'
    ? { kind: 'account', accountId: actor.account.id, email: actor.account.email }
    : { kind: 'api_key', keyId: actor.key.keyId }
}

/** The provenance columns a revision stores for an actor (ADR-0013). */
export function revisionActorOf(actor: Actor): {
  readonly actorKind: 'account' | 'api_key'
  readonly actorAccountId: string | null
  readonly actorCredentialId: string | null
} {
  return actor.kind === 'account'
    ? { actorKind: 'account', actorAccountId: actor.account.id, actorCredentialId: null }
    : { actorKind: 'api_key', actorAccountId: null, actorCredentialId: actor.key.keyId }
}
