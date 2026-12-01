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
 * Makes refresh token replays and reuse visible in the log (LIT-44,
 * ADR-0019). The 30-second replay window means a refresh token used again
 * soon after its rotation is answered, not flagged; this line is how such a
 * use is seen at all.
 *
 * Before the plugin answers a refresh, it reads the presented token's row.
 * A row already revoked means the token was rotated before: inside its
 * window that is `oauth.refresh_replay` (info), the plugin may answer with
 * the same tokens; after it, `oauth.refresh_reuse` (warn), and the plugin
 * ends every refresh-linked token of that person and client. A first use
 * logs nothing.
 *
 * Ids only: the row, client, account and connection. Never the token. The
 * hook never changes the answer: a failure of its own read is logged, and the
 * request goes on as if the hook were not there.
 */

const refreshRequestSchema = z.looseObject({ grant_type: z.literal('refresh_token'), refresh_token: z.string().min(1), client_id: z.string().optional() })

export interface RefreshReuseLogDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** Reads the presented token's row and logs a replay or a reuse. Changes nothing. */
async function logRefreshReuse(dependencies: RefreshReuseLogDependencies, body: unknown): Promise<void> {
  const request = refreshRequestSchema.safeParse(body)

  if (!request.success || !request.data.refresh_token.startsWith(OAUTH_REFRESH_TOKEN_PREFIX)) {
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
    .where(eq(oauthRefreshToken.token, oauthTokenHash(request.data.refresh_token.slice(OAUTH_REFRESH_TOKEN_PREFIX.length))))

  if (row === undefined || row.revoked === null || (request.data.client_id !== undefined && request.data.client_id !== row.clientId)) {
    return
  }

  const [connection] =
    row.authorizationCodeId === null
      ? []
      : await dependencies.db.select({ id: oauthConnection.id }).from(oauthConnection).where(eq(oauthConnection.authorizationCodeId, row.authorizationCodeId))
  const fields = { refresh_token_id: row.id, client_id: row.clientId, account_id: row.userId, connection_id: connection?.id ?? null }

  if (row.replayEndsAt !== null && row.replayEndsAt >= dependencies.now()) {
    dependencies.logger.info('oauth.refresh_replay', fields)
  } else {
    dependencies.logger.warn('oauth.refresh_reuse', fields)
  }
}

export function refreshReuseLogPlugin(dependencies: RefreshReuseLogDependencies) {
  return {
    id: 'lumen-oauth-refresh-reuse-log',
    hooks: {
      before: [
        {
          matcher: (context: { readonly path?: string }) => context.path === '/oauth2/token',
          handler: createAuthMiddleware(async (ctx) => {
            try {
              await logRefreshReuse(dependencies, ctx.body)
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
