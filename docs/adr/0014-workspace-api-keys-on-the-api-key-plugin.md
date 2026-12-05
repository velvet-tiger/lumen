---
title: "ADR-0014: Workspace API keys on Better Auth's API key plugin"
status: accepted (ownership superseded by ADR-0015)
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: 0015-api-keys-belong-to-a-person.md (the ownership model only)
related:
  - 0003-workspaces-on-better-auth-organization-plugin.md
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0013-revisions-as-full-copies.md
---

# ADR-0014: Workspace API keys on Better Auth's API key plugin

## Status

The ownership model here is superseded by ADR-0015: a key now belongs to a person, not a workspace. The plugin choice and the creation rule below still stand.

Accepted on 2026-11-30 with the recommended answers to the open questions (VEL-542).

## Context

Scripts, CI jobs and scheduled agents need to call `/v1` for one workspace and one role. No person signs in for them. Before VEL-542, the guard accepted only a session cookie (`src/server/routes/requireSession.ts`).

Plan §3 names the machine principal: a key belongs to a workspace, has a role (editor or viewer), and is shown once. Plan §7.4 names Better Auth's API key plugin for this. Better Auth 1.7.28 is pinned, and its plugin is on the same version.

The plugin answers most of the need. It hashes the secret, refuses a disabled key on its next check, and records the last request. Its default limit is 10 requests a day per key, which this decision turns off.

The plugin's create call does not fit Lumen's transaction rules. Its writes run outside the transaction that holds Lumen's audit entry, so a failed audit write would leave a key behind (VEL-519). Better Auth's Drizzle adapter also drops fields the plugin does not know, such as Lumen's role. The spike found both in tests on 2026-11-30.

## Decision

1. **The plugin hashes and verifies keys.** `@better-auth/api-key` is pinned at 1.7.28 with `better-auth`. Its `defaultKeyHasher` hashes each secret, and `verifyApiKey` checks each request's key. The plugin's HTTP paths stay closed, as the organisation plugin's do (ADR-0003).
2. **Lumen creates the key's row itself.** The table is `workspace_api_key`. The service (`src/server/services/apiKeys.ts`) generates the secret, hashes it with the plugin's hasher, and inserts the row. The insert and the `api_key.created` audit entry share one transaction. The row holds the role, the last four characters, and the first use. The role decides what a key may do. The plugin's permissions are not used for it, so there is one source of truth.
3. **The guard accepts a key as a second kind of caller.** `requireCaller` reads `Authorization: Bearer lum_…`, asks the plugin whether the secret is live, then reads the row. A disabled or unknown key is refused with 401. A request with a bearer header is judged by that header alone.
4. **Only the record, link, tag and handbook routes take a key,** with the record types, owner candidates and link targets those routes need. (Link targets were removed in VEL-600; the Links panel now uses search suggestions, which a key also reaches.) Every other route keeps the session cookie (`requireSession`). A key cannot manage keys, so owner routes, member routes, invitations, admin, audit and session stay cookie-only. The route matrix test (`src/server/routes/apiKeyAccess.test.ts`) walks every registered route.
5. **A key acts as the actor the service layer receives.** Services take an `Actor` (`src/server/actor.ts`), an account or a key. The workspace scope (`src/server/db/workspaceScope.ts`) decides what each actor reaches. A key reaches its own workspace, with its role. A revoked key reaches nothing.
6. **Owners manage keys with a session cookie only.** Create, list and revoke are owner-only. The service refuses a key on those calls too, so a route that forgot the cookie guard still fails.
7. **Revoking disables a key.** The row, its last use and its audit trail stay for the access review (VEL-552). A disabled key is refused on its next request.
8. **Each change is audited in its own transaction.** `api_key.created` and `api_key.revoked` are written by the change. `api_key.first_used` is written once per key, by the statement that sets `first_used_at`. Concurrent first requests therefore write one entry between them.
9. **The secret is not stored.** The row holds the plugin's hash. Lumen keeps the last four characters for lists. The secret comes back once, in the create response.
10. **No per-key request limit yet.** Lumen writes `rate_limit_enabled` as false on every key, and the plugin's own limit is off. Per-credential limits are VEL-549. *(Update 2026-12-01: Lumen now limits each key itself, in its own limiter, ADR-0017. The plugin's limit stays off.)*

## Consequences

### Positive

- The hash, the create path and the immediate refusal on disable come from the plugin, which is tested against the pinned version.
- One role check serves people and keys. A key's writes go through the same service checks as a member's.
- Revision history names the key that made a change (`actor_kind` `api_key`, with the key's id), using the columns VEL-527 left for VEL-542.

### Negative

- Services take an `Actor` rather than an account. Every service that reads or writes records changed. This is the largest part of VEL-542.
- Lumen owns key creation. The plugin's create call and its list and update routes are not used, so a future plugin change to them does not reach Lumen's keys.
- Each key request makes three reads: the plugin's lookup, Lumen's row, and the plugin's last-request write. The first use adds a transaction.
- The role and last-four columns are nullable in the database. Migration 0018 was applied in development before the service began writing them in the insert. The service always writes both, and a row with no role reaches nothing (`src/server/db/workspaceScope.ts`). Making them NOT NULL needs a fresh migration, and a reset of local databases.
- The plugin's error codes are odd. A key missing a permission answers `KEY_NOT_FOUND`, and a deleted key answers `INVALID_API_KEY`. Both are refused. The mapping in `auth/workspacePlugin.ts` covers the codes a key change can return.

### Risks

- Until VEL-549 ships, a leaked key has no request limit. Revoking it is the only stop. *(Update 2026-12-01: VEL-549 limits each key to 120 requests and 30 writes a minute, ADR-0017. Revoking is still the only way to stop a leaked key.)*
- Writes made with a key do not need a summary or sources. The MCP rule (`provenance_required`) applies only to MCP. Revisions from keys therefore show `surface` `api`, with no summary unless the caller sends one.
- Plugin upgrades must check the table, its columns, `defaultKeyHasher` and the key format again. `src/server/services/apiKeys.ts` copies the plugin's key format: the `lum_` prefix and 64 letters. `src/server/db/schema/apiKeys.ts` names the version it matches.

## Alternatives considered

### Lumen's own hashing and checks

A table with Lumen's own hashing and its own check on each request. It would avoid the plugin's odd error codes. It would also duplicate the hashing and the expiry logic that the plugin already tests. The plugin hasher and verifier fit the pinned version, so Lumen keeps only the creation transaction, which the plugin cannot join.

### The plugin's permissions as the role

Each key would carry `{ record: ['read'] }` or `{ record: ['read', 'write'] }`, and the plugin would check them. This puts the rule in two places. The plugin's refusals for a missing permission use a code that reads as "not found". Lumen's role column keeps one source, so this was rejected.

### Keys that manage keys

An owner-level key would let scripts create keys. The issue gives keys an editor or viewer role only. Keeping key management with a person keeps the audit trail clear about who granted access, so this was rejected.
