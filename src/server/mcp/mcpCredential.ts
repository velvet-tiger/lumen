import type { Actor } from '../actor.ts'
import { bearerSecret } from '../routes/requireSession.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'

/**
 * Who an MCP request is, from its `Authorization` header alone.
 *
 * MCP takes a bearer token only. A session cookie is never read here: a
 * browser sends it on its own, and an agent has no reason to hold one.
 *
 * Today a token is a person's API key (ADR-0015). OAuth access tokens
 * (LIT-44) will be a second `BearerTokenVerifier` in the list, tried in turn.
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
