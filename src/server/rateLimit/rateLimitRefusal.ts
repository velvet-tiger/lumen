import type { Context } from 'hono'

import type { Actor } from '../actor.ts'
import { accountIdOf, auditActorOf } from '../actor.ts'
import type { AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import type { Logger } from '../logger.ts'
import { isSafeMethod } from '../routes/requestRules.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { Credential, CredentialLimiter, LimitDecision, LimitKind } from './credentialLimiter.ts'

/**
 * What happens when a credential is over its limit (VEL-549): a 429, a warning
 * in the log on every refusal, and one `rate_limit.exceeded` audit entry per
 * credential, per limit, per window. The limiter decides; this module acts on
 * the decision.
 */

/** A refused request's audit entry. Written once per credential, limit and window. */
export interface RateLimitExceeded {
  readonly actor: Actor
  readonly surface: AuditSurface
  readonly limit: LimitKind
}

/** The limiter, and where a refusal's audit entry goes. Arrives as a dependency so tests can pass small limits. */
export interface RateLimiting {
  readonly limiter: CredentialLimiter
  readonly recordExceeded: (event: RateLimitExceeded) => Promise<void>
}

/**
 * Writes the entry in a short transaction of its own. Nothing else changes
 * with a refusal, so there is no change for it to share a transaction with.
 */
export function databaseRateLimitRecorder(db: Database): RateLimiting['recordExceeded'] {
  return (event) =>
    db.transaction(async (tx) => {
      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'rate_limit.exceeded',
        actor: auditActorOf(event.actor),
        surface: event.surface,
        workspaceId: null,
        targetId: null,
        details: { limit: event.limit },
      })
    })
}

/** The credential an actor is counted against. A person's sessions share one count; each key and each OAuth connection has its own. */
export function credentialOf(actor: Actor): Credential {
  // Only the kind goes in an error message. An account's actor holds an email.
  const kind: string = actor.kind

  switch (actor.kind) {
    case 'account':
      return { kind: 'account', id: actor.account.id }
    case 'api_key':
      return { kind: 'api_key', id: actor.key.keyId }
    case 'oauth_grant':
      return { kind: 'oauth_grant', id: actor.grant.connectionId }
    default: {
      // A new kind of actor must say which
      // credential it is counted against, so this fails to typecheck until it does.
      const unhandled: never = actor
      void unhandled
      throw new Error(`No rate limit credential for actor kind ${kind}`)
    }
  }
}

/**
 * True for a request that counts against the write limit on `/v1`: any method
 * the origin check treats as a change. GET, HEAD and OPTIONS count only as
 * requests, so OPTIONS is a read if it ever reaches a guard.
 */
export function isWriteMethod(method: string): boolean {
  return !isSafeMethod(method)
}

type Refusal = Extract<LimitDecision, { readonly kind: 'refused' }>

/**
 * Counts a request, and a write when `write` is true, against the actor's
 * credential. The write is counted only when the request was allowed.
 */
export function takeRequest(limiter: CredentialLimiter, actor: Actor, write: boolean): LimitDecision {
  const credential = credentialOf(actor)
  const request = limiter.take(credential, 'request')

  if (request.kind === 'refused' || !write) {
    return request
  }

  return limiter.take(credential, 'write')
}

/**
 * Logs the refusal, writes its audit entry when it is the first of its
 * window, and builds the 429.
 *
 * The first refusal in a window is logged as a warning. Later ones in the
 * same window are logged at debug, so a client that ignores 429 cannot flood
 * the log.
 */
export async function refuseRateLimited(
  c: Context,
  refusal: Refusal,
  event: Omit<RateLimitExceeded, 'limit'>,
  dependencies: { readonly rateLimits: RateLimiting; readonly logger: Logger },
): Promise<Response> {
  const credential = credentialOf(event.actor)
  const fields = {
    credential_kind: credential.kind,
    credential_id: credential.id,
    account_id: accountIdOf(event.actor),
    surface: event.surface,
    limit: refusal.limit,
    retry_after_seconds: refusal.retryAfterSeconds,
  }

  if (!refusal.firstRefusalInWindow) {
    dependencies.logger.debug('rate limit exceeded', fields)
    return rateLimitedResponse(c, refusal.retryAfterSeconds)
  }

  dependencies.logger.warn('rate limit exceeded', fields)

  try {
    await dependencies.rateLimits.recordExceeded({ ...event, limit: refusal.limit })
  } catch (error: unknown) {
    // Deliberately wide. The entry is a side record of a refusal, not a change
    // that must commit. The limit protects Lumen under load, which is when the
    // write is most likely to fail, and not always as a Drizzle query error:
    // postgres.js reports a failed connect or COMMIT unwrapped. Whatever the
    // failure, the caller must get 429, not a 500 that invites a retry now.
    dependencies.logger.error('rate limit audit entry not written', { ...fields, error: safeErrorMessage(error) })
  }

  return rateLimitedResponse(c, refusal.retryAfterSeconds)
}

function rateLimitedResponse(c: Context, retryAfterSeconds: number): Response {
  c.header('Cache-Control', 'no-store')
  c.header('Retry-After', String(retryAfterSeconds))

  return c.json({ error: 'rate_limited', retryAfterSeconds }, 429)
}
