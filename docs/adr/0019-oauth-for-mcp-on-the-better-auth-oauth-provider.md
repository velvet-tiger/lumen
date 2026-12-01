---
title: "ADR-0019: OAuth 2.1 for MCP clients on Better Auth's OAuth provider"
status: accepted
date: 2026-12-01
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0002-better-auth-provisional.md
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0014-workspace-api-keys-on-the-api-key-plugin.md
  - 0015-api-keys-belong-to-a-person.md
  - 0016-stateless-mcp-endpoint-with-bearer-tokens.md
  - 0017-in-memory-rate-limits-per-credential.md
  - 0018-idempotency-keys-and-link-provenance.md
---

# ADR-0019: OAuth 2.1 for MCP clients on Better Auth's OAuth provider

## Status

Accepted on 2026-12-01 (LIT-44). The scopes, the role ceilings, the registration modes and "OAuth on `/mcp` only" are owner decisions (plan §12, decisions 92 to 96). Not yet tried with Claude.ai or ChatGPT; the owner tests Claude.ai through a tunnel.

## Context

A person should connect an MCP client (Claude.ai, Claude Code, ChatGPT) to Lumen without copying a secret. The MCP authorisation spec expects the server to be an OAuth 2.1 authorisation server, or to point at one, with protected resource metadata (RFC 9728), authorisation server metadata (RFC 8414), PKCE, resource indicators (RFC 8707), and client registration by Client ID Metadata Documents or dynamic registration (RFC 7591).

Lumen already signs people in with Better Auth 1.7.28 (ADR-0002). Its OAuth provider plugin, `@better-auth/oauth-provider`, and its CIMD plugin, `@better-auth/cimd`, are published at the same version.

## Decision

1. **Lumen is its own authorisation server**, on `@better-auth/oauth-provider` and `@better-auth/cimd`, both pinned at exactly 1.7.28 (`src/server/auth/oauthProviderPlugin.ts`). The issuer is `<public URL>/v1/auth`, where Better Auth is mounted. Every URL comes from the configured public URL, never the request Host.
2. **Opaque access tokens, with no JWT plugin.** `disableJwtPlugin: true`. Lumen has no signing keys to manage. `/mcp` looks each token up by its hash. Access tokens last an hour; refresh tokens 30 days, and each refresh replaces the refresh token. Reusing a rotated one ends the whole family. Tokens carry the prefixes `lumat_` and `lumrt_`.
3. **One resource.** The only resource is `<public URL>/mcp`. Every client is linked to it on registration, and may ask for nothing else. A token without it, or for anything else, is refused on `/mcp`. OAuth tokens are refused on `/v1`.
4. **Scopes** `lumen:read`, `lumen:write` and `offline_access`. Write includes read.
5. **Registration** by CIMD, and by open dynamic registration, limited to 5 a minute per client IP. Registration grants nothing.
6. **PKCE S256 for every client.** The plugin requires it for public clients and, by default, for every client it registers itself. Lumen closes the plugin's client creation paths, so every client is one of those.
7. **Lumen owns consent.** The plugin sends the browser to `/connect` with a signed query. The page shows the client's host, the person's workspaces with their role, and Read or Read and write. Lumen's route `POST /v1/oauth/consent/approve` records the approval, then calls the plugin's consent in-process to issue the code. The plugin's own consent path is closed. A signed-out person signs in on `/connect`; the sign-in carries the signed query, and the plugin brings them back after Google.
8. **The approval is a connection.** `oauth_connection` holds one approval: the person, the client, the access level, the host shown, and when it was made, first used, last used and revoked. `oauth_connection_workspace` holds the ticked workspaces. A token acts through its person's live connection to its client. It reaches only the ticked workspaces the person is still in, at the lower of their role and the ceiling: read is viewer, write is editor. `lockActorForShare` locks the connection and the workspace's place on it before a write.
9. **Write needs both.** A token may write only when the connection is write and the token's scopes hold `lumen:write`. Otherwise a write tool answers 403 with `error="insufficient_scope"`.
10. **Re-approval replaces.** Approving the same client again revokes the live connection and deletes the plugin's tokens and consent for that person and client, in the same transaction as the new connection. A narrower choice takes effect at once.
11. **Revoking** marks the connection revoked, keeps the row, and deletes the plugin's tokens and consent for that person and client. The client stops at its next request and must ask again. Only the person sees and revokes their own connections.
12. **The person's sign-in is re-checked on every request**, as for a session cookie and an API key: a revoked person's tokens stop, and come back on reinstatement.
13. **Audit and revisions.** `oauth_grant.approved`, `oauth_grant.revoked` (reason `revoked` or `replaced`) and `oauth_grant.first_used`, with the connection as target. A change made through a token records actor kind `oauth_grant`, with the connection id as the credential, in the audit log, revisions and link changes. `oauth_grant` replaces the never-used `oauth_client` kind. Rate limits count per connection, at the API key's limits. Idempotency keys are kept per connection; `idempotency_key.credential_id` lost its foreign key to `api_key`, and triggers delete a credential's keys with it.
14. **Transactions.** The plugin writes through `ctx.context.adapter`, not the transaction adapter, so its writes cannot join Lumen's transaction (read in 1.7.28, `consentEndpoint`). As with API keys (ADR-0014), Lumen writes its own rows, and the plugin's consent and code come after the approval commits. A failure there leaves a connection that no token uses; the next approval replaces it.

## Consequences

### Positive

- No secret to copy. A person connects a client in a browser and can revoke it from Connected apps.
- One scope check: the workspace scope decides reach for keys, grants and sessions alike.
- No signing keys to rotate.

### Negative

- Each `/mcp` request reads the token, the client, the connection and the person.
- Client secrets of confidential clients are stored encrypted with Lumen's auth secret, not hashed. The plugin refuses hashed client secrets without its JWT plugin, because it would sign ID tokens with them (1.7.28, option check in `oauthProvider`). Lumen issues no ID tokens. A secret alone grants nothing.
- Lumen looks up tokens itself. The plugin's in-process validator is internal, and its introspection endpoint needs a confidential client. Lumen hashes as the plugin does; a test pins that the two agree.
- The plugin's first access token is bound to the browser session that approved it, so it ends with that session (12 hours at most). A client with `offline_access` refreshes past that.
- A client's idempotency keys belong to its connection, so a retry after re-approval may create a second record.

### Risks

- **Open registration.** Anyone can register a client. It reaches nothing without a person's approval, and the consent page names the host the code goes to. Registration is limited per IP, in memory.
- **Client IP (LIT-5).** Until the proxy headers are set, a client chooses its own rate limit bucket with `x-forwarded-for`.
- **In-memory limits** are lost on restart and counted per instance (ADR-0017).
- **Not tried with real clients.** Claude.ai and ChatGPT may register or authorise in ways the tests do not cover, such as leaving out `resource`, which Lumen refuses.
- **CIMD is configured but not exercised.** No test fetches a metadata document.

## Verified, read and assumed

- **Verified by running tests:** registration, PKCE required and S256 only, `iss` in the authorisation and error responses, the access token row records the resource, tokens stored as SHA-256 base64url of the token without its prefix, refresh rotation and reuse ending the family, the revocation endpoint, consent through the plugin's in-process call, the sign-in round trip through Google back to `/connect`, the registration rate limit, the closed paths, and the plugin's metadata fields.
- **Read in the 1.7.28 code:** the plugin's schema; its transaction use; `isPKCERequired`; `validateOpaqueAccessToken`'s session rule, which Lumen copies; the client secret rule; the issuer being Better Auth's base URL without the JWT plugin.
- **Assumed:** that Claude.ai and ChatGPT send `resource` and accept this metadata. The MCP spec requires `resource`.

## Alternatives considered

### JWT access tokens with the JWT plugin

Tokens checked without a database read. Rejected for now: signing keys to manage and rotate, and revocation would wait for expiry unless `/mcp` read the database anyway.

### The plugin's consent page and stored consent alone

The plugin can store consent by scope, but not by workspace. Lumen needs the workspaces ticked, and an audit entry in the same transaction, so Lumen owns the approval.

### Building OAuth in Lumen, as Kelpie did

More code to own and review. The plugin covers PKCE, rotation, CIMD and metadata at the version Lumen already pins.

## References

- LIT-44, LIT-7, LIT-5, LIT-46
- RFC 6750, RFC 7591, RFC 8252, RFC 8414, RFC 8707, RFC 9207, RFC 9728
- `src/server/auth/oauthProviderPlugin.ts`, `src/server/services/oauthConnections.ts`, `src/server/routes/oauth.ts`, `src/server/db/schema/oauth.ts`
