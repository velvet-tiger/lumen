import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

import type { Database } from '../db/connection.ts'
import { oauthConnection, oauthRefreshToken } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { OAUTH_REFRESH_TOKEN_PREFIX, oauthTokenHash } from './oauthProviderPlugin.ts'

/**
 * Makes refresh token replays and reuse attempts visible in the log (VEL-550,
 * ADR-0019). The 30-second replay window means a refresh token used again
 * soon after its rotation is answered, not flagged; this line is how such a
 * use is seen at all.
 *
 * Before the plugin answers a refresh (`/oauth2/token`) or a revocation of a
 * refresh token (`/oauth2/revoke`), the hook reads the presented token's row.
 * A first use logs nothing. A row already revoked means the token was
 * rotated or revoked before:
 *
 * - a refresh inside its window logs `oauth.refresh_replay` (info): the
 *   plugin may answer with the same tokens;
 * - a refresh after its window, or any revocation of such a row, logs
 *   `oauth.refresh_reuse` (warn): the plugin may end every refresh-linked
 *   token of that token's connection (VEL-582 patch, ADR-0019). A token
 *   with no authorisation code falls back to every refresh-linked token of
 *   that person and client.
 *
 * These are attempts, not outcomes. The hook runs before the plugin checks
 * the client, the token's expiry, its resource and scopes, or its session,
 * so a line is written even when the plugin then refuses for one of those
 * reasons and nothing is ended or replayed. A body naming another client
 * than the token's is logged too, at warn, with `client_mismatch`.
 *
 * Ids only: the row, both client ids, account and connection. Never the
 * token or its hash. The hook never changes the answer: a failure of its own
 * is logged, and the request goes on as if the hook were not there.
 */

const refreshRequestSchema = z.looseObject({ grant_type: z.literal('refresh_token'), refresh_token: z.string().min(1), client_id: z.string().optional() })
const revokeRequestSchema = z.looseObject({ token: z.string().min(1), token_type_hint: z.string().optional(), client_id: z.string().optional() })

/** The longest request client id a log line carries. Real client ids are far shorter. */
const LOGGED_CLIENT_ID_MAX_LENGTH = 200

export interface RefreshReuseLogDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** The refresh token a request presents, and the client it names, or null when it presents none. Pure. */
export function presentedRefreshToken(path: string, body: unknown): { readonly token: string; readonly clientId: string | null; readonly revocation: boolean } | null {
  if (path === '/oauth2/token') {
    const request = refreshRequestSchema.safeParse(body)

    return request.success && request.data.refresh_token.startsWith(OAUTH_REFRESH_TOKEN_PREFIX)
      ? { token: request.data.refresh_token, clientId: request.data.client_id ?? null, revocation: false }
      : null
  }

  const request = revokeRequestSchema.safeParse(body)

  if (!request.success || !request.data.token.startsWith(OAUTH_REFRESH_TOKEN_PREFIX)) {
    return null
  }

  // An access token sent with a refresh hint is not a refresh token: the prefix decides.
  return { token: request.data.token, clientId: request.data.client_id ?? null, revocation: true }
}

/** Reads the presented token's row and logs a replay or a reuse attempt. Changes nothing. */
async function logRefreshReuse(dependencies: RefreshReuseLogDependencies, path: string, body: unknown): Promise<void> {
  const presented = presentedRefreshToken(path, body)

  if (presented === null) {
    return
  }

  const [row] = await dependencies.db
    .select({
      id: oauthRefreshToken.id,
      clientId: oauthRefreshToken.clientId,
      userId: oauthRefreshToken.userId,
      revoked: oauthRefreshToken.revoked,
      replayEndsAt: oauthRefreshToken.rotationReplayExpiresAt,
      authorizationCodeId: oauthRefreshToken.authorizationCodeId,
    })
    .from(oauthRefreshToken)
    .where(eq(oauthRefreshToken.token, oauthTokenHash(presented.token.slice(OAUTH_REFRESH_TOKEN_PREFIX.length))))

  if (row === undefined) {
    return
  }

  const clientMismatch = presented.clientId !== null && presented.clientId !== row.clientId

  if (row.revoked === null && !clientMismatch) {
    return
  }

  const [connection] =
    row.authorizationCodeId === null
      ? []
      : await dependencies.db.select({ id: oauthConnection.id }).from(oauthConnection).where(eq(oauthConnection.authorizationCodeId, row.authorizationCodeId))
  const fields = {
    refresh_token_id: row.id,
    client_id: row.clientId,
    account_id: row.userId,
    connection_id: connection?.id ?? null,
    revocation: presented.revocation,
    // The request's client id is caller text, so it is cut short before it reaches the log.
    ...(clientMismatch ? { client_mismatch: true, request_client_id: presented.clientId?.slice(0, LOGGED_CLIENT_ID_MAX_LENGTH) } : {}),
  }

  if (!clientMismatch && !presented.revocation && row.replayEndsAt !== null && row.replayEndsAt >= dependencies.now()) {
    dependencies.logger.info('oauth.refresh_replay', fields)
  } else {
    dependencies.logger.warn('oauth.refresh_reuse', fields)
  }
}

/** The plugin paths that take a refresh token. */
const REFRESH_PATHS: ReadonlySet<string> = new Set(['/oauth2/token', '/oauth2/revoke'])

export function refreshReuseLogPlugin(dependencies: RefreshReuseLogDependencies) {
  return {
    id: 'lumen-oauth-refresh-reuse-log',
    hooks: {
      before: [
        {
          matcher: (context: { readonly path?: string }) => context.path !== undefined && REFRESH_PATHS.has(context.path),
          handler: createAuthMiddleware(async (ctx) => {
            try {
              await logRefreshReuse(dependencies, ctx.path, ctx.body)
            } catch (error: unknown) {
              // Deliberately wide: this hook only logs, and must never change the
              // answer to a token request, whatever its own read throws.
              dependencies.logger.warn('oauth.refresh_reuse_check_failed', { error: safeErrorMessage(error) })
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
