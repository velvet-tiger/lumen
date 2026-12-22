import type { Context } from 'hono'

/**
 * The answer to an MCP request with no credential, a refused one, or one
 * without the scope a tool needs.
 *
 * RFC 6750 §3 says a 401 for a bearer-protected resource carries a
 * `WWW-Authenticate: Bearer` challenge. When the request presented a
 * credential that was refused, the challenge adds `error="invalid_token"`.
 * When it presented none, the challenge has no error code.
 *
 * The MCP authorization spec also wants `resource_metadata`, pointing at the
 * protected resource metadata document (RFC 9728 §5.1), and `scope`, the
 * scopes to ask for. A client with neither starts OAuth from there (VEL-550,
 * ADR-0019). A token that may only read, calling a tool that writes, gets
 * 403 with `error="insufficient_scope"` (RFC 6750 §3.1), so the client can
 * ask the person for write access.
 */

export type McpChallengeReason = 'no_credential' | 'invalid_token'

/**
 * The scopes a client should ask for on `/mcp`. `offline_access` is in it, so
 * a client that asks for exactly these gets a refresh token and does not
 * have to send the person back through consent every hour.
 */
export const MCP_CHALLENGE_SCOPES = 'lumen:read lumen:write offline_access'

/** The `WWW-Authenticate` value for `reason`. Pure. */
export function bearerChallenge(reason: McpChallengeReason, resourceMetadataUrl: string): string {
  const parts = ['Bearer realm="lumen"', ...(reason === 'invalid_token' ? ['error="invalid_token"'] : []), `resource_metadata="${resourceMetadataUrl}"`, `scope="${MCP_CHALLENGE_SCOPES}"`]

  return parts.join(', ')
}

/**
 * The `WWW-Authenticate` value for a token that may not write. Pure. It names
 * every scope, not just `lumen:write`: a client steps up by asking for exactly
 * what the challenge names, and re-approval ends its old refresh token, so
 * without `offline_access` here it would be left with none.
 */
export function insufficientScopeChallenge(resourceMetadataUrl: string): string {
  return `Bearer realm="lumen", error="insufficient_scope", scope="${MCP_CHALLENGE_SCOPES}", resource_metadata="${resourceMetadataUrl}"`
}

/** A 401 with the challenge. The body matches the REST routes' `unauthenticated` answer. */
export function mcpUnauthenticated(c: Context, reason: McpChallengeReason, resourceMetadataUrl: string): Response {
  c.header('Cache-Control', 'no-store')
  c.header('WWW-Authenticate', bearerChallenge(reason, resourceMetadataUrl))
  return c.json({ error: 'unauthenticated' }, 401)
}

/** A 403 for a write tool called by a token that may only read. */
export function mcpInsufficientScope(c: Context, resourceMetadataUrl: string): Response {
  c.header('Cache-Control', 'no-store')
  c.header('WWW-Authenticate', insufficientScopeChallenge(resourceMetadataUrl))
  return c.json({ error: 'insufficient_scope' }, 403)
}
