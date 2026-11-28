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

Accepted with the LIT-15 plan approval, 2026-11-28. It builds on ADR-0002, which is still provisional. If D2 (LIT-7) picks another auth library, this decision is revisited with it.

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
- **Lumen guards the roles itself, in two places.** These are one zod enum (`src/server/workspaceRole.ts`), shared by routes, services and the command line, and CHECK constraints on `workspace_member.role` and `workspace_invitation.role`. The constraints allow exactly one of the three, which also rules out the plugin's comma-separated multi-role values. A violation maps to `invalid_role`, never a 500 with SQL in it.
- **A workspace with members always has an owner.** The service refuses to remove or demote the last owner. The plugin writes on its own connection, so two owners acting on each other at once could both pass that check. A deferred constraint trigger (migration 0003, `workspace_member_owner_required`) checks at commit, after locking the workspace row, and refuses a commit that leaves members with no owner. Its error maps to `last_owner`. It also means the first member of a workspace must be an owner, and deleting the account of a workspace's only owner fails while others are members. Account deletion otherwise cascades to the account's memberships.
- **Revoking access keeps the row.** `make revoke` marks the sign-in invitation revoked (`invitation.revoked_at`) and ends every session. Sign-in and the per-request re-check treat a revoked invitation as no invitation. Inviting the address again, to sign in or to a workspace, is refused (409 `revoked`) and never clears it. Only `make reinstate` does, and the person gets back exactly the memberships they had. Deleting the row instead, as the first version of the README said, would let any workspace owner's invitation restore those memberships.
- **Creating workspaces.** `allowUserToCreateOrganization` returns true only for platform admins (Lumen's `platform_admin` table). Lumen does not call the plugin's create, though. A platform admin creates and renames workspaces through `/v1/admin`, which writes the workspace row directly and adds the first owner through the plugin (ADR-0005). `make seed` writes the three starting workspaces straight into the table too.
- **Two invitations.** Inviting someone to a workspace also creates their sign-in invitation, in the same service call. The sign-in gate is unchanged. The workspace invitation is created first, and the sign-in invitation only once that succeeds, so a refused invitation leaves nothing behind. If the second write fails, a retry finds the pending workspace invitation, writes the sign-in invitation (idempotent) and returns the same invitation with 200. A pending invitation with a different role answers 409. A partial unique index allows one pending invitation per address per workspace. The plugin leaves an expired invitation "pending", so the service cancels it before inviting the address again.
- **Cancelling.** Cancelling a workspace invitation also deletes the person's sign-in invitation, but only when it was never accepted, is not revoked, and the address has no other live workspace invitation and no membership.
- **Changes made with a session cookie must come from Lumen's own origin.** The workspace routes refuse a POST, PUT or DELETE authenticated by the session cookie whose `Origin` is missing, `null` or another site. GET, HEAD and OPTIONS are reads. A future API-key credential (LIT-36) skips the check, because browsers do not send it on their own.
- **Names come from Google.** Better Auth's `/update-user` is in `disabledPaths` too, so a member cannot set a display name that others then see.
- **Limits.** Lumen keeps the plugin's defaults: 100 members and 100 pending invitations per workspace. About 5 people use Lumen (plan §3). Reaching either answers 409 `limit_reached`.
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
- **Invitation lifetime is 48 hours by default** (`invitationExpiresIn`, 172800 seconds, `adapter.mjs:738`). Lumen sets it to seven days (LIT-16, `WORKSPACE_INVITATION_LIFETIME_SECONDS`). Measured in a test.
- **The platform admin check applies only to calls with a session.** A server-side `createOrganization` with `userId` and no session is a "system action" that skips `allowUserToCreateOrganization` (`routes/crud-org.mjs`). Only trusted server code can make one, because the HTTP path is closed.
- **The plugin's own last-owner check is partial.** It refuses to remove the last owner. On a role change it checks only when an owner demotes themselves (`routes/crud-members.mjs:284-298`). Lumen's service checks every removal and demotion of the last owner.
- **The plugin tolerates a null inviter.** `workspace_invitation.inviter_id` is nullable with `ON DELETE SET NULL`, so deleting the inviter's account keeps the invitation. The plugin reads `inviterId` only in get-invitation, a closed path. Accepting an invitation whose inviter was deleted works (test in `routes/workspaces.test.ts`).
- **Some plugin refusals carry only a message.** `createInvitation` throws `new APIError("BAD_REQUEST", { message: "ROLE_NOT_FOUND: x" })` with no code. `classifyWorkspaceError` also matches the message prefix.
- **The owner trigger closes a real race.** With the trigger disabled, two owners removing or demoting each other at once left zero owners in every round of the test. With it, one request succeeds and the other answers 409 (`routes/workspaces.test.ts`, "concurrent owner changes").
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
- `make member` changes an existing role only with `CHANGE=yes` (`--change-role`). That write bypasses the plugin, because the plugin's role change needs an owner's session. The role constraint and the owner trigger still hold. It is the recovery path when no owner can use the API. An explicit flag was chosen over "only when the workspace has no owner", because the trigger means that state cannot arise for a workspace with members, so that path could never be tested.
- Revocation is a platform admin's step, on the admin screens or at the command line (LIT-16, ADR-0005).
- Workspace changes are recorded in the audit log, in the same transaction (LIT-13, ADR-0004). The audit log holds invitees' addresses. The log stream carries ids only.

### Risks

- A Better Auth upgrade could add endpoints, change error codes or change role handling. Reading the paths from the plugin covers new endpoints. The tests cover the rest.
- Someone who deletes a sign-in invitation row by hand, instead of using `make revoke`, reopens the gap revocation closes: a later invitation would restore the old memberships. The README says to use `make revoke`.

### Known limits

Lumen is internal, with about 5 users. These edge cases are accepted, not fixed:

- The trigger requires an owner only while a workspace has members. If the only two members are both owners and remove each other at the same moment, the workspace is left empty. `make member EMAIL=… WORKSPACE=… ROLE=owner` adds an owner again.
- Cancelling a workspace invitation can delete a sign-in invitation that a platform admin made with `make invite`, if it was never used. The admin can invite the person again.
- Inviting a revoked address answers 409 `revoked`, so any workspace owner can tell that an address's access was revoked. Reviewed with the admin screens (LIT-16) and kept: the owner needs to know why the invitation failed, and only a platform admin can reinstate.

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
