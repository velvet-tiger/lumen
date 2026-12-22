---
title: "ADR-0024: Kelpie connections hold a sealed workspace key"
status: accepted
date: 2026-12-05
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0014-workspace-api-keys-on-the-api-key-plugin.md
  - ../architecture/kelpie-api.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0024: Kelpie connections hold a sealed workspace key

## Status

Accepted, 2026-12-05. The owner accepted the choices below when approving the plan for VEL-556. Plan §12 records them as decisions 120 and 121.

Note, 2026-12-22 (VEL-763): decision 2 says the API refuses to start without `SECRET_ENCRYPTION_KEY`. That now holds only for an instance that lists Kelpie. See ADR-0026, ["Providers from an instance"](0026-external-references-as-cached-snapshots-behind-providers.md#providers-from-an-instance).

## Context

Plan §8 gives each Lumen workspace one Kelpie Cloud connection. The connection holds a base URL and a Kelpie workspace key (VEL-556).

Lumen must send that key to Kelpie on each check and each later call. ADR-0014 keeps only a hash of each Lumen API key. A hash cannot send a key anywhere. So Lumen must hold the Kelpie key itself, in a form it can open again.

AGENTS.md said Lumen never holds secrets. This ADR adds one named exception. The secret must be sealed, and it must stay out of every answer and log.

## Decision

1. **One stored secret.** Lumen stores the Kelpie workspace key of each connection. It stores no other secret it must send again. Any later secret of that kind needs its own ADR.
2. **Sealed with AES-256-GCM.** Lumen uses AES-256-GCM from Node's `node:crypto`. The key is 32 random bytes in `SECRET_ENCRYPTION_KEY`, base64 encoded. The API refuses to start without it. Each seal draws a new 96-bit IV.
3. **The workspace is bound to the value.** The workspace id is the additional authenticated data. A sealed key copied to another workspace does not open. The stored form is `v1:<iv>:<tag>:<ciphertext>`, with each part in base64.
4. **No rotation in this version.** The owner decided on 2026-12-05 that nothing needs rotating yet. Changing or losing `SECRET_ENCRYPTION_KEY` makes every saved key unreadable. Each workspace then shows that its saved key cannot be opened, and its owner must connect again. Rotation needs its own ADR and a re-seal job, before any deployment that holds keys worth keeping.
5. **The key never leaves the service in a value.** No answer, log line or error holds the key. An answer holds the last four characters only.
6. **Addresses are narrow.** A connection sends the key to `https://au.kelpiecrm.com` only. Plain `http` is refused there. The loopback addresses `localhost` and `127.0.0.1` are allowed over `http` or `https`, for a developer's own Kelpie. Only the origin is stored. A path, query or credential is refused. Redirects are not followed, so the key never reaches a second host.
7. **A check reads only.** The check calls MCP `workspace_get`, then `GET /v1/workspaces/:id/members`, `GET /v1/companies?limit=1` and `GET /v1/pipeline_stages?limit=1`. It needs `read:objects`, `members:read` and `pipeline_stages:read`. The last was added for VEL-560, because a reference shows its item's stage and `read:objects` does not include it. It never writes. VEL-562 checks `webhooks:write`.
8. **A key Kelpie refuses is still saved.** Connect and change save the key first, then run the check. A refused key shows status `failing` with the reason. Disconnect removes the key and keeps the address.
9. **Owners only, by session cookie.** Only an owner of the workspace reads or changes the connection. The routes accept a session cookie, never a workspace API key (ADR-0014).
10. **Audited in the same transaction.** Connect, change and disconnect each write an audit entry in the transaction that makes the change. The entry holds ids and flags only:
    - `kelpie_connection.connected`
    - `kelpie_connection.changed`, with `baseUrlChanged` and `keyReplaced`
    - `kelpie_connection.removed`

    A check writes no entry. A failing key that is tested often would otherwise fill the log.
11. **One connection per workspace.** Each Lumen workspace holds one connection.

### Assumption to confirm

A connection reaches the Kelpie workspace that its key belongs to. This ADR does not decide which Kelpie workspaces Lumen connects to in general. That question is open as Q11 in the plan, tracked as VEL-554. The owner has not answered it. Confirm Q11 before VEL-557 depends on it.

## Consequences

### Positive

- Lumen calls Kelpie with its own key. No person's session is involved.
- A copied or altered value does not open. A database dump alone does not reveal a key.
- Every change to a connection is in the audit log, with its actor.

### Negative

- Lumen now holds a secret. The application and its database must both be protected.
- Each deployment needs one more secret, `SECRET_ENCRYPTION_KEY`. It is managed like the session secret.
- Existing development checkouts need the key before the API starts. `make setup` writes a new key into `.env` when the value is empty.

### Risks

- Losing `SECRET_ENCRYPTION_KEY` disconnects every workspace. Keep a copy in the host's secret store. Hosting is open (VEL-511).
- Someone with both the environment and the database can open every saved key. Keep them apart.
- A check makes three requests, with a 10-second timeout each. Kelpie allows 600 requests per minute per key.
- The client reads JSON answers only. An event-stream answer fails the check as `unexpected_answer`.

## Alternatives considered

### Hash the key, as ADR-0014 does

Rejected. A hash cannot send the key to Kelpie.

### Encrypt in the database with pgcrypto

Rejected. The key would sit in the same database as the data it protects.

### A managed secret store

Not chosen yet. It adds a provider before hosting is decided (VEL-511). It could replace the environment key later, behind the same cipher interface.

### Rotation now

Not chosen. The owner said there is nothing to rotate yet. The `v1` prefix lets a later format sit beside this one.

### A Kelpie Cloud vendor record in Lumen

Dropped from VEL-556. The owner said Lumen's base system does not need it.

## References

- [Plan §8, Kelpie integration](../../apps/literad/docs/plans/plan.md)
- [Kelpie Cloud API for Lumen](../architecture/kelpie-api.md), from VEL-555
- [ADR-0014](0014-workspace-api-keys-on-the-api-key-plugin.md), which keeps only hashes of Lumen keys
- [ADR-0004](0004-append-only-audit-log-in-the-same-transaction.md), which sets the audit rule
