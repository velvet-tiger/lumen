---
title: "ADR-0004: An append-only audit log, written in the same transaction as each change"
status: accepted
date: 2026-11-28
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0002-better-auth-provisional.md
  - 0003-workspaces-on-better-auth-organization-plugin.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0004: An append-only audit log, written in the same transaction as each change

## Status

Accepted with the VEL-519 plan approval, 2026-11-28. It depends on Better Auth internals (ADR-0002, still provisional). If D2 (VEL-513) changes the auth library or its version, the transaction mechanism is checked again.

## Context

Plan §5.6 (ISO 27001 A.8.15) needs an audit log of sign-ins, membership changes, key and grant changes and record writes. It is append-only and kept for 7 years (decision 13). Each entry says who, what, when, which workspace and through which surface. The architecture says every write records its audit entry in the same transaction.

Three kinds of code write the changes Lumen must record:

- Lumen's own Drizzle code: sign-in invitations, revocation, platform admins, seeding, and `make member CHANGE=yes`.
- Better Auth's organization plugin: members, roles and workspace invitations. It writes through its own adapter.
- Better Auth's core: new accounts and sign-in sessions. The OAuth callback creates the session outside any transaction (`better-auth/dist/oauth2/link-account.mjs:373`).

## Decision

- **One table, `audit_entry`.** Columns: actor kind, actor account id, actor credential id, actor email, surface, workspace id, action, target type and id, details (JSON), client-reported IP and time. It has no foreign keys, so deleting an account or workspace never deletes or changes its history.
- **Event types live in code.** `action` is plain text. A zod registry (`src/server/audit/events.ts`) defines each action and the shape of its details. A new event type needs no migration. Actor kind and surface are fixed lists, checked by CHECK constraints.
- **Surfaces and actors.** Surfaces are `ui`, `api`, `mcp` and `cli`. Actor kinds are `account`, `api_key`, `oauth_client`, `operator` and `anonymous`. *Amended 2026-12-01 (VEL-550, ADR-0019):* `oauth_grant` replaced `oauth_client`, which nothing had written; the CHECK constraints changed in migration 0022. `cli` and `operator` cover `make` commands, which run with no account. Approved by the owner with this plan.
- **The database makes it append-only.** Triggers refuse every UPDATE and TRUNCATE. They refuse DELETE of any entry under 7 years old. A BEFORE INSERT trigger sets the time itself, so nobody can insert an entry dated in the past and then delete it. The future retention job (§5.6) can delete entries past 7 years without changing the triggers. The app has no code that updates or deletes an entry.
- **Same transaction, by three routes:**
  - Lumen's own writes run in one `db.transaction` with the audit insert.
  - Plugin writes run inside Better Auth's `runWithTransaction` (`@better-auth/core/context`). The audit row goes through the transaction adapter from `getCurrentAdapter()`. A schema-only plugin (`src/server/auth/auditLogPlugin.ts`, no endpoints or hooks) declares the table, because Better Auth's adapter refuses a model it does not know.
  - New accounts and sign-ins are recorded by Postgres triggers on `user` and `session` inserts. That is the only way to share a transaction with Better Auth's own writes there.
- **Refused sign-ins** change nothing else, so their entry is a single insert.
- **Reading.** `GET /v1/audit` and the `/audit` page. A platform admin sees every entry. A workspace owner sees only entries in workspaces they own. Anyone else, and an owner asking about another workspace, gets 404. Entries with no workspace (sign-ins, platform admins) are for platform admins only.
- **Personal data.** The audit log holds email addresses of actors and invitees, because an audit trail needs them. The log stream now carries ids only. Owner decision, settling the question ADR-0003 left open.

## What was verified, and what was assumed

Verified against Better Auth 1.7.28 in `node_modules`, and by tests against real Postgres:

- `runWithTransaction` opens `adapter.transaction`, keeps the transaction adapter in AsyncLocalStorage, and joins a transaction that is already open (`@better-auth/core/dist/context/transaction.mjs`).
- Every write in the organization plugin's adapter goes through `getCurrentAdapter(baseAdapter)` (`better-auth/dist/plugins/organization/adapter.mjs`). `acceptInvitation` opens its own nested `runWithTransaction` (`routes/crud-invites.mjs:295`), which joins Lumen's.
- Server-side `auth.api.*` calls do not reset the AsyncLocalStorage store. Only the HTTP handler calls `runWithAdapter` (`auth/base.mjs:46`).
- The adapter drops undeclared fields and refuses an unknown model (`@better-auth/core/dist/db/adapter/factory.mjs`), hence the schema-only plugin.
- The audit callback refuses to write if no transaction is active, so a change in Better Auth's AsyncLocalStorage would fail loudly instead of writing outside the transaction. It cannot tell an adapter built with `transaction: false`, where `runWithTransaction` still marks a transaction active but nothing rolls back. Lumen builds the adapter with `transaction: true` (`createAuth.ts`), and the rollback tests fail if that changes.
- A forced audit failure rolls back the change it records, on every write route (tests in `src/server/audit/events.test.ts`). A refusal by the deferred owner trigger (migration 0003) leaves no entry.

Assumed, not verified:

- Later Better Auth versions keep this behaviour. The transaction guard reads the store through `getCurrentDBAdapterAsyncLocalStorage`, which Better Auth marks for internal use. `@better-auth/core` is pinned at exactly the same version as `better-auth` and must move with it. Rerun the audit tests when the pin changes (VEL-513).

## Consequences

### Positive

- No change can commit without its entry, and no entry exists for a change that rolled back.
- Later phases add event types (API keys, OAuth grants, record writes) without a migration.
- The database holds the append-only rule, whatever code writes.

### Negative

- Lumen depends on `@better-auth/core`'s transaction context, which Better Auth calls advanced use.
- Two mechanisms: application inserts and database triggers. Sign-in and account entries are written by triggers.
- Inviting to a workspace commits in two transactions (workspace invitation, then sign-in invitation), each with its own entry. This keeps ADR-0003's retry design.

### Risks

- **The client IP can be spoofed until VEL-511.** `ip_address` comes from a header the client controls until `ipAddressHeaders` and `trustedProxies` are set. Entries cannot be corrected, so the API calls it `clientReportedIp`. VEL-511 must be done before VEL-517. *Update, 2026-12-26 (VEL-789):* Lumen now works the address out from the network connection, and reads a proxy header only as `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` allow. With an https address and neither set, new entries hold no address. Older entries keep what the client claimed, so the API keeps the name `clientReportedIp`.
- **The database owner can drop the triggers.** Stopping that needs the app to connect as a role with only INSERT and SELECT on `audit_entry`. That is a hosting decision (VEL-511).

### Known limits

Lumen is internal, with about 5 users. These are accepted, not fixed:

- Accepting an invitation while a membership is added at the same moment answers 500, not 409. Both changes roll back.
- On a role change through the API, a concurrent change can make the recorded `from` role stale. `make member CHANGE=yes` reads it with a row lock.
- Break-glass sign-ins will look like Google sign-ins until VEL-520 records the sign-in method.
- Sign-out and session expiry are not recorded. The ticket does not ask for them.
- Refused sign-ins add entries that cannot be deleted for 7 years. Each needs a real Google round trip, and the rate limit bounds them once VEL-511 fixes the client IP. *Update, 2026-12-26 (VEL-789):* it does, once a deployment behind a proxy has set how to find the client's address.
- The sign-in gate writes its refusal on a second pool connection while Better Auth holds one. The rate limit makes pool exhaustion unlikely.

## Alternatives considered

### Write the entry after the change, outside its transaction

Rejected. A crash between the two leaves a change with no entry, which A.8.15 does not allow.

### Database triggers for every event

Rejected. A trigger cannot see the actor, the surface or the caller's credential for plugin writes. It is used only where Better Auth writes outside any transaction.

### Plugin hooks (`organizationHooks.after*`)

Rejected. Most plugin routes run no transaction, so the hooks run after the write has committed.

## References

- Plan §5.6 and §12: [plan.md](../../apps/literad/docs/plans/plan.md)
- ADR-0003: [Workspaces on Better Auth's organization plugin](0003-workspaces-on-better-auth-organization-plugin.md)
- VEL-519: https://linear.app/velvet-tiger/issue/VEL-519
