---
title: State tracker
description: What is built, what is decided, and what to work on next. Living checklist against the Linear issues.
status: active
updated: 2026-11-29
type: Plan
related:
  - plan.md
---

# State tracker

Last evaluated 2026-11-29.

Tick an item only when its work exists and is verified: code that builds and is tested, or a decision recorded in the plan's §12. Update this file in the same change as the work.

- `[x]` done and verified
- `[~]` partly done. The line says what is missing
- `[ ]` not started

## Snapshot

**The app scaffold is built (LIT-9).** It has a Hono server, Postgres with Drizzle migrations, a pg-boss worker, a React UI and `/healthz`, with tests against real Postgres. Google sign-in for invited addresses is built (LIT-12) and works against real Google. Workspaces, roles and workspace isolation are built (LIT-15) on Better Auth's organization plugin, behind Lumen's own routes (ADR-0003). The app shell (LIT-17) reads the real session, which now lists the person's workspaces. The audit log is built (LIT-13, ADR-0004): every L0 security event writes an append-only entry in the same transaction as its change. The admin screens are built (LIT-16, ADR-0005): a platform admin sets up workspaces and invites the first people from the UI, and owners manage members and invitations in each workspace's Settings. The record engine is built (LIT-20, ADR-0006): one `record` table, a type registry in code and a service for create, read, list, update, archive, restore and hard delete. The Project type is built (LIT-29). The Person type is built (LIT-31, ADR-0007): the people directory lives in Company, any member sees Person names to choose an owner, and a Person's page lists what they own. The record routes the screens need are built (part of LIT-25), and the generic record screens list, show, create and edit Projects and People (LIT-26). Links, history, capabilities and pasted images are placeholders. The plan is agreed in outline, with three decisions and one question still open.

## What to work on next

These issues have nothing left blocking them:

1. **LIT-7: Spike on Better Auth (D2).** Sign-in and workspaces are built on the pinned version. The combined test of API keys, the passkey and OAuth for MCP is still missing.
2. **LIT-10: Run CI on every push.** The commands it needs now exist.
3. **LIT-5: Decide the hosting region (D4).** Blocks the staging deploy and attachments.

## Open decisions

| Decision | Issue | Blocks |
|---|---|---|
| D2: auth library | LIT-7 | Sign-in, workspaces, API keys, OAuth |
| D4: hosting region | LIT-5 | Staging, attachments, and choosing every vendor that holds Lumen data |
| D5: which agent writes need approval | LIT-59 | Proposals (L4) |
| Q11: Kelpie workspace mapping | LIT-48 | The Kelpie connection (L3) |

## L0: Foundation

- [ ] LIT-5 Decide the hosting region (D4)
- [x] LIT-6 Decide where the repository lives (D6). Decided as decision 15: `literad/lumen` on GitHub. The Linear issue is still open
- [~] LIT-7 Spike: confirm Better Auth covers Lumen's auth needs (D2). The docs review is recorded in ADR-0002, provisional. better-auth is now pinned at exactly 1.7.28 and its Google sign-in is checked against the package (LIT-12). Missing: one combined test of all five needs, including organisations, API keys, the passkey and OAuth for MCP.
- [x] LIT-8 Set up the repository and agent docs
- [x] LIT-9 Scaffold the app: server, UI, database and tests. `make setup` on a fresh copy, then `make test`, `make typecheck` and `make lint`, all pass. No app tables yet: they wait on D3
- [ ] LIT-10 Run CI on every push
- [ ] LIT-11 Deploy Lumen to staging. Must do before it ships: set Better Auth's `advanced.ipAddress.ipAddressHeaders` and `trustedProxies` to match the host's proxy (`IP_ADDRESS` in `src/server/auth/createAuth.ts`, LIT-5). Without them the audit log's client IP is whatever the client sends, and a client can choose its own rate-limit bucket by sending x-forwarded-for, and behind a proxy that appends to that header every client shares one bucket, so one client can lock everyone out of sign-in
- [x] LIT-12 Google Workspace sign-in, invitation only. Built and tested: Better Auth with Google only, a sign-in gate that refuses unverified, uninvited and wrong-domain addresses on every sign-in, the invitation table, `make invite`, `GET /v1/session`, the sign-in page and sign-out. Tests drive the real Better Auth flow against Postgres with only Google's token endpoint stubbed. Sessions last a fixed 12 hours. Revoking the invitation (`make revoke`, LIT-15) ends them at once and keeps the address out until `make reinstate`. Removing the domain ends them on the next request that uses them, on `/v1/session`, the workspace routes or any Better Auth endpoint except sign-in start, the callback and sign-out, and clears the cookie. Google's tokens are not stored. Sign-in start and the callback are rate limited per IP, in memory, so one server instance only. Requests with no client IP share one bucket with a higher limit. Signed in with a real Google OAuth client in a browser on 2026-11-28: one user, one session, the invitation accepted and no Google tokens stored. Known limits: revoking access is a platform admin's step, on the admin screens or with `make revoke` (LIT-16). The rate limit's client IP depends on the host's proxy headers (LIT-5). Sign-ins, refused sign-ins and new accounts are in the audit log (LIT-13). `npm audit --omit=dev` now lists drizzle-kit's moderate esbuild advisory (GHSA-67mh-4wv8-2f99), because better-auth names drizzle-kit as an optional peer and npm then counts it as production. Lumen never loads drizzle-kit at runtime
- [x] LIT-13 Audit log. Built and tested (ADR-0004). One `audit_entry` table with no foreign keys. Event types are a zod registry in code (`src/server/audit/events.ts`), so new ones need no migration. Recorded: sign-ins, refused sign-ins, new accounts, sessions ended by revocation or a failed re-check, sign-in invitations created, revoked, reinstated and removed, platform admins granted, workspaces created, and workspace invitations, acceptances, members added, role changes and removals. Each entry has the actor (account, or operator for `make` commands), surface (`ui`, `api`, `mcp` or `cli`), workspace, target, details and client-reported IP. Every entry commits in the same transaction as its change: Lumen's writes share a `db.transaction`, plugin writes run in Better Auth's `runWithTransaction`, and sign-ins and new accounts are recorded by database triggers. Tests force the audit insert to fail and check the change rolled back, on every write route. The database refuses every UPDATE and TRUNCATE, and any DELETE of an entry under 7 years old. It also sets the time itself on insert. Platform admins see every entry at `GET /v1/audit` and on the `/audit` page; workspace owners see their own workspaces' entries; everyone else gets 404. `GET /v1/session` now gives the caller's role in each workspace, so the page can offer owners a filter for the workspaces they own. The log stream now carries ids only. `@better-auth/core` is pinned at exactly 1.7.28 and must move with `better-auth`. Known limits are in ADR-0004. The retention clean-up job is not built; it is first needed in 2033. API key, OAuth grant and record-write events arrive with L2 and L1
- [ ] LIT-14 Break-glass passkey sign-in for the platform admin. Must record the sign-in method in the audit log: the session trigger records every sign-in as `auth.signed_in` (LIT-13)
- [x] LIT-15 Workspaces, roles and workspace isolation. Built and tested on Better Auth 1.7.28's organization plugin, with all 22 of its HTTP paths disabled (ADR-0003). Lumen's routes: `GET /v1/workspaces/:slug`, its members, changing a role, removing a member, inviting, cancelling an invitation, and `POST /v1/invitations/:id/accept`. `GET /v1/session` lists the caller's workspaces. A workspace the caller is not in answers 404, the same as one that does not exist, on every route. Only owners change members and invitations; editors and viewers get 403. The last owner cannot be removed or demoted, including by two owners acting at once: a deferred database trigger refuses any commit that leaves members with no owner. Changes made with the session cookie must come from Lumen's origin. Revoked access (`make revoke`) is not restored by a new invitation; `make reinstate` restores it. `/v1/auth/update-user` is closed, so names come from Google. Roles are owner, editor or viewer only, checked by one zod enum and by CHECK constraints, because the plugin also accepts its default roles. Inviting to a workspace also creates the sign-in invitation, and cancelling removes it again when it was only for that invitation. Isolation is one scope module with a registry of workspace-owned tables and a test that catches a missed one. `make seed`, `make admin`, `make member`, `make revoke` and `make reinstate` manage a development database. Changes are recorded in the audit log (LIT-13). ADR-0003 lists its accepted edge cases. Creating and renaming workspaces, resending invitations and the seven-day invitation lifetime came with LIT-16
- [~] LIT-16 Admin screens: workspaces, invitations and members. Built and tested (ADR-0005). Platform admins: `/v1/admin` lists, creates and renames workspaces, gives any account a role (owner included), lists accounts with their access, invites addresses to sign in, and revokes and reinstates access. Anyone else gets 404 on every admin route, before the body or Origin is read. Creating, renaming and changing a role are direct writes with their audit entry in one transaction; adding a member goes through the plugin. A retry finishes a create that stopped before its owner was added. An admin cannot revoke themselves, and nobody can revoke the last platform admin who can sign in, even two admins acting at once. Every change to a workspace invitation locks it and checks it is still pending first. Cancelling removes an unused sign-in invitation only when the canceller sent it. Owners: `GET /v1/workspaces/:slug/invitations` lists pending invitations, expired ones too, and `POST .../invitations/:id/resend` replaces one with a new invitation in one transaction, with the same checks as inviting. Invitees: `GET /v1/invitations` lists their own live invitations, and `POST /v1/invitations/:id/decline` declines one. Invitations last seven days. `GET /v1/session` gives `platformAdmin`. The UI has a Settings section in every workspace (members for all; invite, roles, remove, resend and cancel for owners), an `/admin` area, and "Your invitations" on the no-workspaces page and in the account menu. The kit gained input, label, dialog, table and a native select. Tests: every route and refusal against real Postgres, one audit entry per change, a forced audit failure rolling back each new write, jsdom tests for each screen, and the L0 path end to end through the API (`src/server/routes/admin.test.ts`). Known limits are in ADR-0005. Missing: the L0 path walked through once in a real browser, from a fresh database, before ticking
- [~] LIT-17 App shell and workspace switcher. Shell, switcher, account menu, tokens and component kit are built and tested, on laptop and phone. The placeholder session is gone: the shell reads the real session from `/v1/session` (LIT-12). The session now lists the person's real workspaces (LIT-15), so the switcher has something to show once someone is given a role (`make member`). Missing: the design review before L1 screens build on it
- [ ] LIT-18 Access-review export

## L1: Records and handbook

- [x] LIT-19 Decide how records are stored (D3). Decided as decision 21: one generic `record` table (ADR-0006)
- [x] LIT-20 Record engine. Built and tested (ADR-0006). One `record` table (migrations 0007 and 0008) with the envelope columns, CHECK constraints on title, slug, classification, fields and revision, a unique slug per workspace and type, `workspace_id` that refuses a workspace delete while it has records, and `owner_id` that refuses deleting a Person who still owns a record. `record` is in the scope registry. The type registry (`src/server/records/`) declares each type's Zod fields schema, statuses, review interval in months, classification, owner rule and allowed links, and gives JSON Schema for a type's fields for LIT-25 and the MCP tools. The service (`src/server/services/records.ts`) checks every write against the type, derives a slug from the title, sets the review date from the type, and uses the revision for optimistic concurrency: a write on an old revision answers `stale` with the current version. Any role reads; editors and owners write; viewers get `forbidden`; a record outside the caller's scope is `not_found`. Each write checks the caller's membership again inside its transaction, with the row locked for share, so a removal or demotion since the first check stops it. The owner must be a Person that is not archived. The body is limited to 1,000,000 characters and the fields to 256 KiB of JSON (`too_large`). Hard delete is for platform admins only, checked again inside its transaction with the row locked, on archived records, and refuses a Person who still owns a record in any workspace (`owner_in_use`). Every write records `record.created`, `record.updated`, `record.archived`, `record.restored` or `record.deleted` in the same transaction, with the type and revision only: no title or slug. A stored record that no longer matches its type makes reads throw. Known limits: the production registry holds Project and Person only (LIT-29, LIT-31); no capabilities (LIT-23); no revision history (LIT-21); an owner must be a current Person in Company (LIT-31), and owners become links in LIT-22; a Person who owns records cannot be hard-deleted until each one has a new owner. Routes and screens are now in LIT-25 and LIT-26
- [ ] LIT-21 Revisions, history and revert
- [ ] LIT-22 Links between records, including across workspaces
- [ ] LIT-23 Capabilities taxonomy
- [ ] LIT-24 Attachments
- [~] LIT-25 REST API v1 for records, with OpenAPI. Built and tested, the part the record screens need (`src/server/routes/records.ts`): `GET /v1/record-types` and `GET /v1/record-types/:name` (with the JSON Schema of the fields and the classification scale), `GET /v1/owner-candidates` (current Persons in every workspace the caller reaches, never one outside it), and under `/v1/workspaces/:slug/records` list, read, create, `PATCH` with `If-Match`, archive and restore. A read gives the revision as the ETag, `"3"`. A change with no `If-Match` answers 428 `if_match_required`, a malformed one 400 `invalid_if_match`, and an old revision 409 `stale` with the current record, changing nothing. The list filters by type, status, owner and typed text or yes/no fields (`field.<name>=`), sorts by last update, title or review date, pages with a cursor tied to its sort, and shows archived records only with `archived=true`. Refusals: 404 not found, 403 viewer, 400 malformed, 422 against the type (with the fields at fault), 409 conflicts, 413 too large. Bodies and queries are checked with zod; bodies over 8 MiB are not read. Text Postgres would refuse is refused first, with 400: a NUL character in any text input, filter, typed field or cursor, input nested more than 64 levels deep or holding more than 100,000 values (checked with memory that follows the depth, not the size), and a review date in year 0000. The query string is read as raw pairs, so a parameter named `__proto__` is refused rather than lost. A cursor holds up to the longest title in its worst JSON form. `requireSession` now checks a request once when two route groups guard its path. Tests: every route and refusal against real Postgres, a stale update and archive, cross-workspace 404, viewer 403 and the Origin check. Missing: the OpenAPI document, idempotency keys on create, API keys as a credential (LIT-36), and a hard delete route. Field filters use JSON lookups with no expression index yet (ADR-0006 says to add one per filtered field)
- [~] LIT-26 Record screens: list, detail and edit. Built and tested in `src/web/records/`, with no type-specific screen code: every screen reads the type's statuses, owner rule, classification and the JSON Schema of its fields from the types API. `records/recordSections.ts` maps Projects to `project` and People to `person`; the other sections stay placeholders until their types exist. List: status, owner and typed field filters, sort, "Show archived", "Load more", and a per-type default kept in this browser's local storage. A saved status, owner or field filter the type or the person's access no longer supports is dropped on load. Detail: the markdown body (react-markdown, raw HTML never rendered; only `/path`, `#` and `?` links stay in Lumen, every other link opens in a new tab with `rel="noopener noreferrer"`; images are never loaded and show as plain text naming their address until attachments exist), fields at the side, Archive and Restore after confirming. Edit and create: a form generated from the JSON Schema (text, long text, choice, date, number, yes/no, and rows to add and remove), owner from the owner candidates, and a markdown editor with a preview. A field shape the form cannot show is an error and blocks saving. The server's problems show under their input, with row numbers mapped past empty rows that were not sent; any problem no input shows goes in the notice, with its path. Saving sends `If-Match`; on 409 the newer version is shown and nothing is overwritten. To save, the person loads the newer version; their unsaved body, title and every other value they changed stay on screen, read-only, to copy back in. Closing the notice leaves the form as it was, and a save from it is refused again. Viewers see no write controls. Tests: jsdom tests with a test-only type for list, filters, saved defaults, view, create, edit, a field problem, a conflicting save, archive and restore, and a viewer; and a check that every production type's fields fit the generic form. Missing: links (LIT-22) and history (LIT-21) are placeholder panels; no capabilities (LIT-23); no pasted images (LIT-24); the conflict notice cannot say who saved until revisions exist (LIT-21); every member now sees owners' names (LIT-31), but an archived Person who still owns a record shows as "A person you cannot see", because owner candidates leave archived Persons out (LIT-22); a walk-through in a real browser and the design review (LIT-17)
- [ ] LIT-27 Handbook: Page type and handbook tree
- [ ] LIT-28 Vendor type
- [~] LIT-29 Project type. Built and tested (`src/server/records/projectType.ts`): the name is the title, `summary` (optional, up to 2,000 characters) and `documentationLinks` (optional, up to 50 of label and http or https address), statuses idea, active, paused and retired, and a required owner. Proposals to confirm, as the plan does not say: a 12-month review interval, and no classification, because plan §5.6 gives the scale to Vendors, Systems and Pages. Links to Systems (`uses`) and Vendors (`depends_on`) are declared only. Missing: links (LIT-22) and capabilities (LIT-23)
- [ ] LIT-30 System type
- [~] LIT-31 Person type: the people directory. Built and tested (ADR-0007, decisions 22 to 26). `src/server/records/personType.ts`: the name is the title; a required work email, stored in lower case and unique among Persons (service check and the `record_person_email_unique` index, migration 0009); title, team, capabilities (up to 20 short text values until LIT-23), manager (a Person id), employment (employee, contractor or advisor), start and end dates (end not before start), location and time zone (an IANA name). The schema is strict, so HR fields are refused. Statuses active and left; a 12-month review interval, still a proposal. Every Person is classified as personal information: a type can now fix its classification, and any other is refused as `classification_fixed`. Persons can be written in Company only (`person_outside_company`), and owners must be current Persons there. Any member of any workspace gets every current Company Person's name as an owner candidate; the full record needs Company membership. A manager must be a current Person in Company with no loop back (`manager_invalid`, `manager_cycle`), checked only when it changes; a hard delete refuses while someone names the Person as manager (`manager_in_use`). Person writes and hard deletes lock the Company workspace row, so the checks cannot race. `GET /v1/people/:id` gives a Company member the Person, the current records they own in every workspace the member reaches (at most 500, with `ownedTruncated`), and whether a platform account signs in with the work email. The UI: the People section lists Company's directory; in any other workspace it points to Company; a Person's page has an Owns panel and an account line; the generic form gained a list-of-text control and a Person picker, and shows a fixed classification read-only. Tests: Person rules and the page against real Postgres (`services/people.test.ts`), the route, the type, the controls and the screens. Known limits: no data step moves placeholder Persons made outside Company or lower-cases their emails, because no deployed data exists yet (the local database held no records when checked); a create must name the fixed classification, which is not filled in; the account line says an account uses the address, which stays true after access is revoked; no concurrent test drives two Person writes against the lock. A time zone in capitals, such as `AUSTRALIA/SYDNEY`, is accepted and stored as typed. Missing: a walk-through in a real browser; the manager and owners as links (LIT-22); capabilities as the taxonomy (LIT-23)
- [ ] LIT-32 Search
- [ ] LIT-33 Needs-attention view and review dates
- [ ] LIT-34 Compliance-readiness views
- [ ] LIT-35 Seed Lumen's first content

## L2: Agent surface

- [ ] LIT-36 Workspace API keys
- [ ] LIT-37 MCP server foundation
- [ ] LIT-38 MCP read tools
- [ ] LIT-39 MCP write tools, with provenance required
- [ ] LIT-40 lumen_guide: how agents should use Lumen
- [ ] LIT-41 MCP review queue and verify tools
- [ ] LIT-42 Content guardrails on every write
- [ ] LIT-43 Rate limits per credential
- [ ] LIT-44 OAuth 2.1 sign-in for MCP clients
- [ ] LIT-45 Workspace activity feed
- [ ] LIT-46 Add API keys and OAuth grants to the access review
- [ ] LIT-47 Test Lumen's MCP server with real clients

## L3: Kelpie

- [ ] LIT-48 Decide which Kelpie Cloud workspaces Lumen connects to (Q11)
- [ ] LIT-49 Spike: confirm what Kelpie Cloud's API gives Lumen
- [ ] LIT-50 Kelpie connection for each workspace
- [ ] LIT-51 Kelpie references on records
- [ ] LIT-52 Kelpie picker
- [ ] LIT-53 Vendors show their Kelpie company and contacts
- [ ] LIT-54 Projects link to Kelpie partnerships, deals and opportunities
- [ ] LIT-55 Match Lumen people to Kelpie users
- [ ] LIT-56 Receive Kelpie webhooks to keep references fresh
- [ ] LIT-57 Nightly reconcile of Kelpie references
- [ ] LIT-58 Kelpie references in the API and MCP tools

## L4: Compliance and upkeep

- [ ] LIT-59 Decide which agent writes need a person's approval (D5)
- [ ] LIT-60 Design the compliance record types
- [ ] LIT-61 Compliance types: obligations, controls and evidence
- [ ] LIT-62 Seed obligations for the APPs, vendor due diligence and ISO 27001
- [ ] LIT-63 Proposals and approvals for agent changes
- [ ] LIT-64 Renewal and review reminders
- [ ] LIT-65 Scheduled maintenance agent
- [ ] LIT-66 Semantic search
- [ ] LIT-67 Search inside attached PDFs
- [ ] LIT-68 Virus-scan attachments

Blockers between issues are recorded in Linear. Check an issue's "blocked by" list before starting it.
