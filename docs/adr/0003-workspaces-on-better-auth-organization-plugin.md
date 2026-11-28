---
title: "ADR-0003: Workspaces on Better Auth's organization plugin, behind Lumen's routes"
status: accepted
date: 2026-11-28
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0002-better-auth-provisional.md
  - ../plans/plan.md
  - ../plans/state-tracker.md
---

# ADR-0003: Workspaces on Better Auth's organization plugin, behind Lumen's routes

## Status

Accepted, 2026-11-28, by the owner, for LIT-15. It builds on ADR-0002, which is still provisional. If D2 (LIT-7) picks another auth library, this decision is revisited with it.

## Context

Plan §3 needs workspaces as the data boundary, with three roles each (owner, editor, viewer), invitations, and isolation: a person sees a workspace only if they are a member of it. Better Auth 1.7.28 is already pinned for sign-in. Its `organization` plugin stores organisations, members, roles and invitations, and checks permissions.

The plugin also brings its own public HTTP endpoints, its own default roles, and its own answers (for example 403 for "not a member"). Lumen's rules say the UI and agents use one API, and that a workspace the caller cannot reach answers "not found".

## Decision

Use the plugin as the engine. Lumen owns the surface.

- **The plugin's HTTP paths are closed.** All 22 `/organization/*` paths go in Better Auth's `disabledPaths`, read from the plugin's own endpoint list (`src/server/auth/workspacePlugin.ts`). Better Auth answers each with 404 (`api/index.mjs:169-171`, an exact match). Server-side calls through `auth.api.*` skip that check and still work.
- **Lumen's routes call a service layer, which calls the plugin server-side** through the `Authenticator` interface (`WorkspaceChanges`). Nothing outside `src/server/auth/` imports Better Auth types.
- **Isolation lives in one scope module** (`src/server/db/workspaceScope.ts`). It reads the caller's memberships, and every query on a workspace-owned table takes its condition from it. A registry lists those tables, and a test fails if a table with a `workspace_id` column is missing from it. Reads go through the scope. Changes go through the plugin.
- **404, never 403, for an unreachable workspace.** A workspace the caller is not in, or one that does not exist, answers 404 `not_found` with the same body. A workspace the caller can reach, where their role is too low, answers 403 `forbidden`. The service checks scope and role first. One function (`classifyWorkspaceError`) maps the plugin's errors to Lumen's refusals. An invitation for someone else maps to `not_found` too.
- **Model and field names.** The plugin's models are renamed `workspace`, `workspaceMember` and `workspaceInvitation`, because Lumen already has an `invitation` table for sign-in. Its `organizationId` field is renamed `workspaceId`, so every workspace-owned table has a `workspace_id` column.
- **Roles.** Custom owner, editor and viewer roles, through `createAccessControl`. `creatorRole: 'owner'`. Only owners manage members and invitations. Teams and dynamic access control are off.
- **Lumen guards the roles itself, in two places:** one zod enum (`src/server/workspaceRole.ts`) shared by routes, services and the command line, and CHECK constraints on `workspace_member.role` and `workspace_invitation.role`. The constraints allow exactly one of the three, which also rules out the plugin's comma-separated multi-role values. A violation maps to `invalid_role`, never a 500 with SQL in it.
- **Creating workspaces.** `allowUserToCreateOrganization` returns true only for platform admins (Lumen's `platform_admin` table). Creating and renaming workspaces through the API is LIT-16. `make seed` writes the three starting workspaces straight into the table.
- **Two invitations.** Inviting someone to a workspace also creates their sign-in invitation, in the same service call. The sign-in gate is unchanged. The sign-in invitation is written first and is idempotent, so a retry after a partial failure completes both. A retry of a request that already went through returns the same pending invitation with 200. A pending invitation with a different role answers 409.
- **The platform admin sees no workspace content without a membership.** Scope comes only from memberships.

## What was verified, and what was assumed

Verified against the installed package (`node_modules/better-auth/dist/plugins/organization/`, 1.7.28) and in tests against real Postgres:

- **Closed paths.** All 22 HTTP paths answer 404 with a live session cookie, and the server-side calls still work. Test: `src/server/auth/workspacePlugin.test.ts`.
- **Default roles are merged in, not replaced.** Custom roles do not replace the default roles. 1.7.28 merges its defaults (owner, admin, member) into the custom ones:
  - `organization.mjs:579-582` builds `{ ...defaultRoles, ...opts.roles }`.
  - `routes/crud-members.mjs:307` (`updateMemberRole`) and `routes/crud-invites.mjs:105-108` (`createInvitation`) accept any default role as well as the custom ones.
  - `addMember` (`routes/crud-members.mjs:71`) does not check the role at all.
  - Without the constraints, `admin` and `member` were stored by all three calls. With them, all three are refused, and so is `owner,editor`. Test: `workspacePlugin.test.ts`.
- **Types and runtime differ.** The plugin's TypeScript types for `createInvitation` and `addMember` already refuse `admin`. Its types for `updateMemberRole` accept any string. The runtime accepts the defaults everywhere.
- **Stored default roles grant nothing.** Permission checks use only the custom roles (`has-permission.mjs:25`). So a stored `admin` would have granted no permission, but it would still have been shown as a role.
- **Invitation lifetime is 48 hours by default** (`invitationExpiresIn`, 172800 seconds, `adapter.mjs:738`). Measured in a test. Lumen does not change it. Expiry settings are LIT-16.
- **The platform admin check applies only to calls with a session.** A server-side `createOrganization` with `userId` and no session is a "system action" that skips `allowUserToCreateOrganization` (`routes/crud-org.mjs`). Only trusted server code can make one, because the HTTP path is closed.
- **The plugin's own last-owner check is partial.** It refuses to remove the last owner. On a role change it checks only when an owner demotes themselves (`routes/crud-members.mjs:284-298`). Lumen's service checks every removal and demotion of the last owner.
- **Accepting an invitation writes `session.activeOrganizationId`.** The plugin requires the column. Lumen keeps the workspace in the URL, so the column goes unused.

Assumed, not verified:

- Later Better Auth versions keep these behaviours. When the pin changes, rerun `workspacePlugin.test.ts` and compare the schema again.

## Consequences

### Positive

- Memberships, invitations and permission checks come from the library.
- Isolation is in one module, with a test that catches a missed table.
- A database constraint holds the role rule whatever code writes the row.

### Negative

- Two invitation tables: Lumen's sign-in `invitation` and the plugin's `workspace_invitation`.
- The plugin's error codes are mapped by hand. A new code in a later version is rethrown, and fails the request as a 500, until it is mapped.
- `make member` cannot change an existing member's role: the plugin's role change needs an owner's session. An owner changes it through the API.

### Risks

- A Better Auth upgrade could add endpoints, change error codes or change role handling. Reading the paths from the plugin covers new endpoints. The tests cover the rest.
- Changes with a session cookie are new. The workspace routes also refuse a change whose `Origin` is not Lumen's own, on top of SameSite=Lax cookies. Non-browser clients will use API keys (LIT-36), not cookies.

## Alternatives considered

### Use the plugin's own HTTP endpoints

Rejected. They answer 403 for "not a member", accept the default roles, and would give the UI an API agents do not share.

### Lumen's own membership tables, without the plugin

Rejected for now. It works, but rebuilds what the plugin does. It stays the fallback if D2 changes the auth library.

### Plugin hooks to refuse other roles

Rejected by the owner in favour of a database constraint, which holds for every writer, not only calls that pass through the plugin.

## References

- Plan §3 and §5.4: [plan.md](../plans/plan.md)
- ADR-0002: [Better Auth as the auth library (provisional)](0002-better-auth-provisional.md)
- LIT-15: https://linear.app/literad/issue/LIT-15
- Better Auth 1.7.28 source, `node_modules/better-auth/dist/plugins/organization/`
