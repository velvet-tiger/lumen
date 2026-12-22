import type { Actor } from '../actor.ts'
import { bearerSecret } from '../routes/requireSession.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import type { OAuthConnectionService } from '../services/oauthConnections.ts'

/**
 * Who an MCP request is, from its `Authorization` header alone.
 *
 * MCP takes a bearer token only. A session cookie is never read here: a
 * browser sends it on its own, and an agent has no reason to hold one.
 *
 * A token is either an OAuth access token an MCP client got with a person's
 * approval (VEL-550, ADR-0019), or a person's API key (ADR-0015). Each kind has
 * a `BearerTokenVerifier`, tried in turn.
 */

export type McpAuthentication =
  | { readonly kind: 'authenticated'; readonly actor: Actor }
  /** No `Authorization` header at all. */
  | { readonly kind: 'no_credential' }
  /** A header that is not a usable bearer token, or a token no verifier accepts. */
  | { readonly kind: 'invalid_token' }

/** Checks one kind of bearer token. Null: not a token this verifier accepts. */
export type BearerTokenVerifier = (token: string) => Promise<Actor | null>

/** Accepts a live API key, as the person it belongs to. */
export function apiKeyVerifier(apiKeys: Pick<ApiKeyService, 'authenticate'>): BearerTokenVerifier {
  return async (token) => {
    const authentication = await apiKeys.authenticate(token, 'mcp')

    return authentication.kind === 'valid' ? { kind: 'api_key', key: authentication.key } : null
  }
}

/**
 * Accepts an OAuth access token issued for `/mcp`, as the client acting
 * through its person's live approval. Passes on a token without the access
 * token prefix, so the next verifier tries it.
 */
export function oauthGrantVerifier(connections: Pick<OAuthConnectionService, 'authenticate'>): BearerTokenVerifier {
  return async (token) => {
    const authentication = await connections.authenticate(token, 'mcp')

    return authentication?.kind === 'valid' ? { kind: 'oauth_grant', grant: authentication.grant } : null
  }
}

/**
 * Reads the request's credential. Changes nothing itself, though a verifier may
 * record a key's first use (services/apiKeys.ts).
 */
export async function authenticateMcpRequest(authorization: string | undefined, verifiers: readonly BearerTokenVerifier[]): Promise<McpAuthentication> {
  if (authorization === undefined) {
    return { kind: 'no_credential' }
  }

  const token = bearerSecret(authorization)

  if (token === null) {
    return { kind: 'invalid_token' }
  }

  for (const verify of verifiers) {
    const actor = await verify(token)

    if (actor !== null) {
      return { kind: 'authenticated', actor }
    }
  }

  return { kind: 'invalid_token' }
}
