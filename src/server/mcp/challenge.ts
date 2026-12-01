import type { Context } from 'hono'

/**
 * The answer to an MCP request with no credential, or a refused one.
 *
 * RFC 6750 §3 says a 401 for a bearer-protected resource carries a
 * `WWW-Authenticate: Bearer` challenge. When the request presented a
 * credential that was refused, the challenge adds `error="invalid_token"`.
 * When it presented none, the challenge has no error code.
 *
 * The MCP authorization spec also wants `resource_metadata` in the
 * challenge, pointing at the protected resource metadata document. Lumen has
 * no such document until OAuth for MCP (LIT-44), so the challenge leaves it
 * out rather than point at nothing.
 */

export type McpChallengeReason = 'no_credential' | 'invalid_token'

/** The `WWW-Authenticate` value for `reason`. Pure. */
export function bearerChallenge(reason: McpChallengeReason): string {
  return reason === 'invalid_token' ? 'Bearer realm="lumen", error="invalid_token"' : 'Bearer realm="lumen"'
}

/** A 401 with the challenge. The body matches the REST routes' `unauthenticated` answer. */
export function mcpUnauthenticated(c: Context, reason: McpChallengeReason): Response {
  c.header('Cache-Control', 'no-store')
  c.header('WWW-Authenticate', bearerChallenge(reason))
  return c.json({ error: 'unauthenticated' }, 401)
}
