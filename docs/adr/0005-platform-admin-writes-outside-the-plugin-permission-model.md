---
title: "ADR-0005: Platform admin administration, with direct writes outside the plugin's permission model"
status: accepted
date: 2026-11-28
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0003-workspaces-on-better-auth-organization-plugin.md
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0005: Platform admin administration, with direct writes outside the plugin's permission model

## Status

Accepted with the VEL-522 design approval, 2026-11-28. It builds on ADR-0003 and ADR-0004.

## Context

VEL-522 needs a platform admin to set Lumen up from the UI alone: create and rename workspaces, invite people to sign in, make someone a workspace owner, and revoke or reinstate access. The L0 test is that a platform admin can set up all three workspaces and invite the first users without the command line.

Better Auth's organization plugin checks permissions through the caller's membership. Its update and role-change calls need a session that is an owner of that workspace. Plan §3 says a platform admin is not a member of every workspace, and has no access to workspace content without a membership. So the plugin's own checks would refuse most of what an admin needs to do.

Plan §7 says the UI and agents use the same API. The admin screens must not have endpoints of their own.

## Decision

Platform admin administration is its own service (`src/server/services/platformAdmin.ts`) behind its own routes under `/v1/admin` (`src/server/routes/admin.ts`). Some of its writes go straight to the database, outside the plugin's permission model, with Lumen's own checks and the database's rules in front of them.

- **404 for anyone who is not a platform admin.** Every `/v1/admin` route needs a session (401 without one). Then a middleware checks `isPlatformAdmin` and answers 404 `not_found` before the body or the Origin is looked at, so nothing shows the route exists. The service checks again on every operation, because MCP will call it without the route.
- **Admin screens show names, members and invitations only.** The admin reads come from trusted reads named "for administration" (`listMembersForAdministration`, `listPendingInvitationsForAdministration`, `listWorkspacesForAdministration` in `src/server/db/workspaceReads.ts`, and `src/server/db/accountReads.ts`). They read the workspace, membership, workspace invitation, account (`user`), sign-in invitation and platform admin tables. They read no workspace content. An admin still gets 404 from `/v1/workspaces/:slug` for a workspace they are not in.
- **Creating a workspace is a direct insert, then a plugin call.** Lumen inserts the workspace row and its `workspace.created` entry in one transaction, like `make seed`. Then it adds the first owner through the plugin's `addMember`, a system call with no session, which writes `workspace.member_added` in the plugin's transaction. The owner defaults to the admin. A failure between the two leaves a workspace with no members. A retry with the same slug and name finishes it, and so does creating a workspace `make seed` wrote that nobody has joined. Any other use of a taken slug is 409 `slug_taken`.
- **Renaming is a direct update.** The row is locked, the old and new names go in `workspace.renamed`, and both commit together. The slug never changes. The same name again changes nothing and records nothing.
- **Giving an account a role in any workspace.** A new member is added through the plugin's `addMember`, as `make member` does. An existing member's role is changed with Lumen's own locked write (`changeMemberRoleDirectly`, shared with `make member --change-role`), with `workspace.member_role_changed` in the same transaction. The deferred owner trigger (migration 0003) still holds, so demoting the last owner, or making a first member who is not an owner, answers 409 `last_owner`.
- **Sign-in invitations, revoking and reinstating** reuse `inviteAddress`, `revokeAccess` and `reinstateAccess`. These now take the actor and surface explicitly. The `make` commands pass `operator` and `cli`; the admin routes pass the admin's account and `ui`. An admin's sign-in invitation also records them as the inviter. An admin may not revoke their own access (409 `cannot_revoke_self`). Nobody, admin or command line, may revoke the last platform admin who can still sign in (409 `last_platform_admin`): the revoke locks every `platform_admin` row first, inside its transaction, so two admins revoking each other at once run one after the other and the second is refused. A test runs that race.
- **Owners first sign in.** A platform admin can only give a role to an account that exists, so a new owner is invited to sign in, signs in once, and is then made owner. An unknown account id answers 422 `unknown_account`.

The same change adds owner and invitee routes to the workspace service, which stay inside the plugin's permission model: listing pending invitations, resending one (cancel with reason `resent`, then create a new one, both in one plugin transaction), listing one's own invitations, and declining one through the plugin's `rejectInvitation`. Resending applies the same checks as inviting: an allowed domain, not revoked, not already a member. Invitations now last seven days.

Every change to a workspace invitation (cancel, resend, accept, decline) first locks the invitation row inside its transaction and checks it is still pending (`lockPendingInvitation` in `src/server/auth/createAuth.ts`). The plugin's `cancelInvitation` does not check the status at all (`routes/crud-invites.mjs:414`), and the service's own check runs before the transaction. Without the lock, a cancel and an accept at the same moment could leave a cancelled invitation with a membership. An invitation no longer pending answers `not_found`.

Cancelling a workspace invitation removes the address's unused sign-in invitation only when the person cancelling sent it. One a platform admin or the command line sent is kept.

## What was verified, and what was assumed

Verified against the installed package (`node_modules/better-auth/dist/plugins/organization/`, 1.7.28) and in tests against real Postgres:

- **`addMember` with no session is a system call.** `make member` already relies on it, and `src/server/auth/workspacePlugin.test.ts` covers `createOrganization` the same way. The admin tests add owners through it.
- **`rejectInvitation` exists** (`routes/crud-invites.mjs:357`). It needs a session, checks the caller is the recipient and the invitation is pending, and sets the status to `rejected`. It does not check expiry, so the service does. Its HTTP path is one of the closed ones; the server-side call works.
- **Plugin reads join Lumen's transaction.** The organization adapter reads and writes through `getCurrentAdapter(baseAdapter)` (`adapter.mjs`). So inside one `runWithTransaction`, `createInvitation` sees the invitation `cancelInvitation` just cancelled, and the resend works. A test forces the second audit entry to fail and checks the cancellation rolled back.
- **`invitationExpiresIn` is in seconds.** Both `adapter.mjs:738` and `routes/crud-invites.mjs:141` call `getDate(invitationExpiresIn || 172800, "sec")`. The plugin test measures seven days.
- **The plugin's own update calls need a member's session.** `updateOrganization` (`routes/crud-org.mjs`, about line 197) reads the session, looks up the caller's member row in that workspace, and refuses `USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION` without one, then checks `organization: ["update"]` for its role. `updateMemberRole` (`routes/crud-members.mjs`, from line 237) runs behind `orgSessionMiddleware`, and Lumen already relies on its member permission check (ADR-0003). An admin who is not an owner there has neither, which is why Lumen writes directly.

Assumed, not verified:

- Later Better Auth versions keep these behaviours. When the pin changes, rerun the admin, workspace and plugin tests.

## Consequences

### Positive

- A platform admin sets up every workspace and invites the first people from the UI. The L0 path is one end-to-end test in `src/server/routes/admin.test.ts`.
- The UI and agents share the routes. Nothing in the admin screens has an endpoint of its own.
- Every admin change has exactly one matching audit entry, with the admin as the actor, and a forced audit failure rolls it back. Tests cover each write route.

### Negative

- Three writes bypass the plugin's permission model: creating, renaming, and changing a role. Lumen's own checks, the role CHECK constraint and the owner trigger guard them instead.
- Creating a workspace is two transactions, not one. The retry rule above covers the gap.
- An admin can give a role to a revoked account. It has no effect until the account is reinstated, which is when the role is meant to apply.

### Risks

- A new admin write that forgets the platform admin check would act on any workspace. The route middleware and the service both check, and the tests call every admin route as a non-admin.
- The 404 for non-admins means a typo in an admin path also answers 404. The tests use the real paths.

### Known limits

Lumen is internal, with about 5 users. These are accepted:

- Inviting a revoked address answers 409 `revoked`, so any workspace owner can tell that an address's access was revoked (ADR-0003). Kept as a low-impact known limit.
- Revoking another platform admin is allowed while another admin can still sign in. A platform admin whose sign-in invitation was deleted by hand, or whose address is outside AUTH_ALLOWED_DOMAINS, does not count.
- If owner A invites an address and co-owner B cancels the invitation, the unused sign-in invitation A created stays, because only its sender removes it. The address can then sign in to a Lumen with no workspace for it, which gives no access to any content. Both the invitation and the cancellation are in the audit log, and a platform admin can revoke the address.
- Two admins creating the same new slug at the same moment can both pass the "unfinished workspace" check after the first insert, and each add a different first owner. Both are owners, both additions are in the audit log, and either can step down. Not fixed: it needs two admins acting within milliseconds on the same new slug.

## Alternatives considered

### Make the admin a member of every workspace

Rejected. It would give the admin access to every workspace's content, which plan §3 rules out.

### Use the plugin's `createOrganization` with the admin's session

Rejected. It makes the caller the owner every time, and creating a workspace for someone else would then need a second change to remove the admin.

### Plugin hooks or a custom permission for the admin

Rejected. The plugin's permission checks read the caller's member row in that workspace, which an admin does not have. Working around that inside the plugin would be more code than the three direct writes, and would depend more on its internals.

## References

- Plan §3 and §7: [plan.md](../../apps/literad/docs/plans/plan.md)
- ADR-0003: [Workspaces on Better Auth's organization plugin](0003-workspaces-on-better-auth-organization-plugin.md)
- ADR-0004: [An append-only audit log](0004-append-only-audit-log-in-the-same-transaction.md)
- VEL-522: https://linear.app/velvet-tiger/issue/VEL-522
- Better Auth 1.7.28 source, `node_modules/better-auth/dist/plugins/organization/`
