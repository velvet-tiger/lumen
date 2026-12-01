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

Accepted on 2026-12-01 (LIT-44). The scopes, the role ceilings, the registration modes and "OAuth on `/mcp` only" are owner decisions (plan §12, decisions 92 to 100). Not yet tried with Claude.ai or ChatGPT; the owner tests Claude.ai through a tunnel. Amended the same day after the QA and security reviews (fix rounds 1 to 3), and after the owner's decisions of 2026-12-01 on encrypted client secrets, one connection per approval, and the one-host rule: decisions 5, 7, 8, 9, 10, 11, 14 and 15 to 21.

## Context

A person should connect an MCP client (Claude.ai, Claude Code, ChatGPT) to Lumen without copying a secret. The MCP authorisation spec expects the server to be an OAuth 2.1 authorisation server, or to point at one, with protected resource metadata (RFC 9728), authorisation server metadata (RFC 8414), PKCE, resource indicators (RFC 8707), and client registration by Client ID Metadata Documents or dynamic registration (RFC 7591).

Lumen already signs people in with Better Auth 1.7.28 (ADR-0002). Its OAuth provider plugin, `@better-auth/oauth-provider`, and its CIMD plugin, `@better-auth/cimd`, are published at the same version.

## Decision

1. **Lumen is its own authorisation server**, on `@better-auth/oauth-provider` and `@better-auth/cimd`, both pinned at exactly 1.7.28 (`src/server/auth/oauthProviderPlugin.ts`). The issuer is `<public URL>/v1/auth`, where Better Auth is mounted. Every URL comes from the configured public URL, never the request Host. Its metadata is served at `/.well-known/oauth-authorization-server/v1/auth` (RFC 8414 §3.1, the issuer's path inserted) and, for clients that look only at the root, at `/.well-known/oauth-authorization-server`. Both say issuer `<public URL>/v1/auth`. RFC 8414 §3.3 asks a client to check that the issuer matches the URL it derived the document from, so a strict client finds the inserted path, and the root copy only serves clients that do not check.
2. **Opaque access tokens, with no JWT plugin.** `disableJwtPlugin: true`. Lumen has no signing keys to manage. `/mcp` looks each token up by its hash. Access tokens last an hour; refresh tokens 30 days, and each refresh replaces the refresh token. A client that sends the same refresh again within 30 seconds of the rotation gets the same answer back, the same access and refresh tokens, and nothing else changes (`refreshTokenReuseInterval: 30`, owner decision, 2026-12-01). Read in 1.7.28: the rotation stores its answer, encrypted with the auth secret, on the old refresh token row (`storeRefreshTokenRotationReplay`), and a reuse inside the window returns it only when the effective scopes, the resources (the token's own when the request leaves them out) and the sender constraint all match (`getRefreshTokenRotationReplay`). A reuse inside the window that does not match is refused (`invalid_grant`) with no wipe. A reuse after the window ends every refresh-linked token of that person and client, across all their connections to it (see Risks). The replayed tokens are the ones the rotation made, so they carry the same `authorizationCodeId` and act under the same connection (tested). Tokens carry the prefixes `lumat_` and `lumrt_`.
3. **One resource.** The only resource is `<public URL>/mcp`. Every client is linked to it on registration, and may ask for nothing else. Consent refuses, before writing anything, a request whose resources are not exactly `<public URL>/mcp` (`wrong_resource`), since its token could not work. `/mcp` still refuses a token without it. OAuth tokens are refused on `/v1`.
4. **Scopes** `lumen:read`, `lumen:write` and `offline_access`. Write includes read.
5. **Registration** by CIMD, and by open dynamic registration, limited to 5 a minute per client IP. Registration grants nothing. A registration body is at most 16 KiB, and its fields are capped: 10 redirect URIs of 2,000 characters, a name of 200, 10 contacts, a software statement of 8 KiB. A daily job deletes clients older than 30 days that no person ever approved (`jobs/oauthClientPurge.ts`). It locks candidates `FOR UPDATE SKIP LOCKED` and deletes by id, so a client being approved at that moment is skipped. `oauth_connection.client_id` does not cascade (migration 0023, `no action`, checked at the end of the statement so deleting an account still removes its connections and the clients it registered); if the purge wins the race, the approval answers `not_found`, not 500.
6. **PKCE S256 for every client.** The plugin requires it for public clients and, by default, for every client it registers itself. Lumen closes the plugin's client creation paths, so every client is one of those.
7. **Lumen owns consent, every time, and every time makes a new connection.** The plugin sends the browser to `/connect` with a signed query. The page shows the client's host, the person's workspaces with their role, and Read or Read and write. Lumen's route `POST /v1/oauth/consent/approve` calls the plugin's consent in-process to issue the code, then records the approval. The plugin's own consent path is closed, and the consent the plugin stores is deleted with the approval, so every authorisation comes back through `/connect`; refresh does not read it (read in 1.7.28, `handleRefreshTokenGrant`, and tested). A signed-out person signs in on `/connect`; the sign-in carries the signed query, and the plugin brings them back after Google. A refused sign-in comes back to `/connect` too. Consent refuses a request it cannot complete: no `lumen:` scope, the wrong resource, or a request for a fresh sign-in (`prompt=login`, `create`, `select_account`, or `max_age`), each with its own message.
8. **Each approval is a connection, bound to its code.** `oauth_connection` holds one approval: the person, the client, the access level, the host shown, the hash of the authorisation code the approval issued (`authorization_code_id`, unique), and when it was made, first used, last used and revoked. `oauth_connection_workspace` holds the ticked workspaces. The plugin stores the code's hash as `authorizationCodeId` on every access and refresh token descended from the code, refreshed ones included (read in 1.7.28: `createOpaqueAccessToken` and `createRefreshToken` write it; `handleAuthorizationCodeGrant` passes the code's hash; `handleRefreshTokenGrant` passes `refreshToken.authorizationCodeId`). `/mcp` resolves a token to the one connection with that code, and checks its person and client match too. A token with no code, or a code no approval recorded, is refused. So every token resolves to exactly one connection, and never acts under another. It reaches only the ticked workspaces the person is still in, at the lower of their role and the ceiling: read is viewer, write is editor. `lockActorForShare` locks the connection and the workspace's place on it before a write.
9. **Write needs both.** A token may write only when the connection is write and the token's scopes hold `lumen:write`. Otherwise a write tool answers 403 with `error="insufficient_scope"` and `scope="lumen:read lumen:write offline_access"`. A client steps up by asking for exactly that; the step-up makes a new connection (decision 10), and `offline_access` is in the challenge so that new connection gets its own refresh token.
10. **Each approval keeps its own connection** (owner decision, 2026-12-01). A second approval of the same client, from another device or to step up to write, makes a new connection and leaves the earlier one as it is. Each appears in Connected apps, with its own access, workspaces, times and status, and is revoked on its own. Rate limits are per connection, so N approvals give a person N request budgets for one app, as N API keys do. **Step-up** (owner decision, 2026-12-01): a step-up keeps the earlier connection, and there is no option to revoke it from the consent page. Instead `/connect` lists the person's live connections to the same client, with access, workspaces and when each was made and last used, says that approving adds a connection and changes none of them, and links to Connected apps, where the person revokes an earlier one. Binding tokens to their code also closes the earlier review finding that a code issued under one approval could act under a later one.
11. **Revoking** marks one connection revoked, keeps the row, and, in the same transaction, deletes its unexchanged code (the plugin's `verification` row, keyed by the code's hash: Lumen sets no `verification.storeIdentifier`, read in better-auth 1.7.28 `db/verification-token-storage.mjs`), the access and refresh tokens descended from its code, and any stored consent. That connection stops at its next request; the person's other connections to the same client keep working. A refresh racing the revoke may still mint new tokens, if the plugin's rotation commits before the revoke's delete; `/mcp` refuses them, because the connection is revoked. A connection with no usable token or code left shows as **Ended** in Connected apps (sorted after live ones), and revoking it removes it from the list; no new audit reason. Live is a hint, not a promise: it counts unexpired, unrevoked tokens and codes only, so a connection can show Live while `/mcp` would refuse each of its tokens, for example a token without `offline_access` whose browser session has ended, a token for the wrong resource or bound to a key (`cnf`), or a disabled client. Only the person sees and revokes their own connections.
12. **The person's sign-in is re-checked on every request**, as for a session cookie and an API key: a revoked person's tokens stop, and come back on reinstatement.
13. **Audit and revisions.** `oauth_grant.approved`, `oauth_grant.revoked` (reason `revoked`) and `oauth_grant.first_used`, with the connection as target. A change made through a token records actor kind `oauth_grant`, with the connection id as the credential, in the audit log, revisions and link changes. `oauth_grant` replaces the never-used `oauth_client` kind. Rate limits count per connection, at the API key's limits. Idempotency keys are kept per connection; `idempotency_key.credential_id` lost its foreign key to `api_key`, and triggers delete a credential's keys with it.
14. **Transactions and order.** Before recording, Lumen checks in the same transaction that the plugin stored an unexpired code with that hash, issued to this person for this client (`codeWasIssued`); otherwise it refuses as `consent_refused` and records nothing. The plugin writes through `ctx.context.adapter`, not the transaction adapter, so its writes cannot join Lumen's transaction (read in 1.7.28, `consentEndpoint`). As with API keys (ADR-0014), Lumen writes its own rows. The plugin issues the code first. Lumen keeps it until its own transaction commits: the connection, the workspaces, the audit entry, and the deletion of the plugin's stored consent. Only then does the browser get the redirect. If the plugin refuses, or answers with anything but a code for the request's redirect URI, nothing changes, and the person's existing connections keep working. If Lumen's transaction fails, the code never leaves the server and the plugin's consent is deleted. Two approvals of one client at once both stand, as two connections. If the plugin throws after storing its consent, or the approval fails and deleting that consent fails too, the consent cleanup still runs or is logged with ids only, and the first error is the one raised. Success means a code for the request's own redirect URI: scheme, host, port and path compared one by one, since a private-use scheme has no origin to compare.
15. **One host per client** (owner decision, 2026-12-01, kept until the owner's Claude.ai test through a tunnel: if Claude.ai is refused, the rule is relaxed to several hosts, with every host shown on the consent page). A registration whose redirect URIs send codes to more than one host is refused (`invalid_redirect_uri`). Loopback addresses on any port count as one host; a private-use scheme counts with its host, so `x-claude://claude.ai` and `https://claude.ai` are two. The same rule refuses authorisation for a client registered otherwise, such as by CIMD.
16. **The host shown.** For a CIMD client, its client id's host, and the redirect's when that differs. For any other client, the host of the redirect URI the request uses. A non-https redirect shows its scheme (`x-claude://claude.ai`, `http://127.0.0.1:33418`). The host shown is stored on the connection, and Connected apps shows the same.
17. **The challenge asks for refresh.** A 401 on `/mcp` names `scope="lumen:read lumen:write offline_access"`, so a client that follows it gets a refresh token. A request with no scope gets the same set, as the client's registered scopes.
18. **No DPoP.** `/mcp` checks no DPoP proofs, so the metadata does not advertise DPoP, and `/mcp` refuses a token bound to a key (`cnf`).
19. **Public clients revoke with no authentication.** The metadata lists `none` among the revocation endpoint's methods; the plugin's endpoint accepts it (tested).
20. **A client's owner grants nothing.** A person who registers a client while signed in becomes its `user_id` in the plugin. Lumen closes the plugin's client management paths, so that owner can neither change nor delete the client, nor see anyone's connections to it. Deleting that person's account sets `user_id` to null (migration 0024) and keeps the client, so other people's connections to it keep working.
21. **Confidential client secrets stay encrypted** (owner decision, 2026-12-01). The plugin refuses hashed client secrets without its JWT plugin; see Negative and Risks.

## Consequences

### Positive

- No secret to copy. A person connects a client in a browser and can revoke it from Connected apps.
- One scope check: the workspace scope decides reach for keys, grants and sessions alike.
- No signing keys to rotate.

### Negative

- Each `/mcp` request reads the token, the client, the connection and the person.
- Client secrets of confidential clients are stored encrypted with Lumen's auth secret, not hashed (owner decision, 2026-12-01: kept). The plugin refuses hashed client secrets without its JWT plugin, because it would sign ID tokens with them (1.7.28, option check in `oauthProvider`). Lumen issues no ID tokens. A secret alone grants nothing.
- Lumen looks up tokens itself. The plugin's in-process validator is internal, and its introspection endpoint needs a confidential client. Lumen hashes as the plugin does; a test pins that the two agree.
- Signing out of Lumen in the browser revokes the access tokens issued in that session at once (measured: the plugin sets `revoked` on sign-out). A client without `offline_access` has no refresh token, so it stops at once and must ask again. A client with `offline_access` refreshes past it; the challenge asks for it.
- A client's idempotency keys belong to its connection, so a retry after re-approval may create a second record.

### Risks

- **Open registration.** Anyone can register a client. It reaches nothing without a person's approval, and the consent page names the host the code goes to. Registration is limited per IP, in memory.
- **Client IP (LIT-5).** Until the proxy headers are set, a client chooses its own rate limit bucket with `x-forwarded-for`.
- **In-memory limits** are lost on restart and counted per instance (ADR-0017).
- **Not tried with real clients.** Claude.ai and ChatGPT may register or authorise in ways the tests do not cover, such as leaving out `resource`, which Lumen refuses, or registering redirect URIs on two hosts.
- **Rotating the auth secret.** Confidential clients' secrets are encrypted with `BETTER_AUTH_SECRET`. Lumen refuses `BETTER_AUTH_SECRETS`, the rotation list, so changing the secret makes every stored client secret unreadable, and those clients must register again. Public clients are not affected.
- **The plugin's client management paths must stay closed.** A client registered with no session has no owner (`user_id` null), and so does one whose owner's account was deleted. The plugin's ownership check lets such a client through, so re-opening those paths would let any signed-in person change or delete it.
- **The refresh replay window.** For 30 seconds after a rotation, the old refresh token, sent again with the same request, gets the same tokens back. So a stolen refresh token used within 30 seconds of its rotation is not detected as reuse: the thief gets the same tokens the client got, and no family wipe warns anyone. The plugin also keeps that answer, the access and refresh tokens themselves, encrypted with the auth secret, on the old refresh token row (`rotation_replay_response`). It does not clear it when the window ends, so the row holds an encrypted copy of tokens that may still be live, until the row is deleted (a family wipe, Lumen's revoke, or by hand). This is the one place Lumen's database holds a token other than as a hash. Clearing expired replay answers would need a job of Lumen's; not built.
- **Refresh token reuse reaches across connections.** Reusing a rotated refresh token after the 30-second replay window, or revoking an already-rotated or already-revoked one at the revocation endpoint, makes the plugin end every refresh token of that person and client, and every access token linked to a refresh token (`refreshId` set: every token issued with `offline_access`), at once, across all their connections to that client (1.7.28, `invalidateRefreshFamily`, by client and user; pinned by a test). Revoking a live refresh token at the revocation endpoint ends only that token and its access tokens (tested). This only takes access away, never grants it: the affected connections show as Ended, and the person approves again. Changing it needs a plugin patch.
- **Migration 0026 writes no audit entries.** It revoked any live connection made before codes were bound (0025). The audit log has no actor or surface for a migration (`AUDIT_ACTOR_KINDS`, `AUDIT_SURFACES`), unlike revisions, which have `system` and `migration`. Those rows existed only in development databases.
- **A failed cleanup.** If an approval fails and deleting the plugin's stored consent then fails too (the database gone at that moment), that consent stays. Later authorisations of that client by that person skip `/connect`, and the plugin issues codes no connection records. `/mcp` refuses every token from those codes, so no access is granted: the effect is lost availability until the consent is deleted, by approving or revoking a connection to that client, or by hand. Both failures are logged, with ids only.
- **CIMD is configured but not exercised.** No test fetches a metadata document.

## Verified, read and assumed

- **Verified by running tests:** registration, PKCE required and S256 only, `iss` in the authorisation and error responses, the access token row records the resource, tokens stored as SHA-256 base64url of the token without its prefix, refresh rotation and reuse ending the family, the revocation endpoint, consent through the plugin's in-process call, the sign-in round trip through Google back to `/connect`, the registration rate limit, the closed paths, the plugin's metadata fields, refresh without the stored consent, sign-out revoking a session's access tokens, and the public revocation.
- **Read in the 1.7.28 code:** the plugin's schema; its transaction use; `isPKCERequired`; `validateOpaqueAccessToken`'s session rule, which Lumen copies; the client secret rule; the issuer being Better Auth's base URL without the JWT plugin; `handleRefreshTokenGrant` not reading consent; a registration with no scope getting every scope.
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
