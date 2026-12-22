---
title: "ADR-0030: The first platform admin, through a pending grant on the invitation"
status: accepted
date: 2026-12-09
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0005-platform-admin-writes-outside-the-plugin-permission-model.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0030: The first platform admin, through a pending grant on the invitation

## Status

Accepted. The owner chose both ways in on 2026-12-09 (VEL-652), with decision 175 in plan §12.

## Context

A new Lumen lets nobody in. Sign-in needs an invitation (VEL-518). Only a platform admin can invite from the screens, and `make admin` only works on an account that already exists. So the first admin needed a shell on the database host, `make invite`, a sign-in, then `make admin`. A hosted deployment may have no shell at all (VEL-511).

## Decision

- **The sign-in invitation can carry a pending admin grant.** `invitation.pending_admin_grant` is null, `command` or `setting` (migration 0038). The next sign-in of that address grants platform admin and clears the mark, in one transaction with a `platform_admin.granted` audit entry (ADR-0004). It runs in Better Auth's session hook, after the invitation is marked accepted, in `src/server/auth/bootstrapAdmin.ts`. A failure there is logged and put right by the next sign-in, as marking the invitation accepted is.
- **`make bootstrap EMAIL=...`** invites the address and marks it `command`. If the account already exists, it grants platform admin at once. It refuses what `make invite` refuses: an address that is not one, one outside `AUTH_ALLOWED_DOMAINS`, and one whose access was revoked.
- **`BOOTSTRAP_ADMIN_EMAIL`** names one address. While no platform admin has ever been granted, the sign-in gate invites that address and marks it `setting`, then lets it in. It does so only when the sign-in passes every other rule, so a wrong domain or an unverified address writes nothing. Once any admin has been granted, the setting does nothing, so it can stay set. The server refuses to start if the address is not in `AUTH_ALLOWED_DOMAINS`.
- **"Ever granted" reads the audit log as well as `platform_admin`.** The log is append-only, so removing every admin does not open the setting again.
- **A `setting` grant is withdrawn, not applied, if an admin was granted between the mark and the sign-in.** A `command` grant always applies, as `make admin` would.
- **`make bootstrap` replaces a `setting` mark with `command`, and clears any mark when it grants at once.** Revoking access clears the mark too, so reinstating never brings back an admin grant.
- **Every mark writes a `platform_admin.grant_pending` audit entry**, with `via` set to `bootstrap_command` or `bootstrap_setting`. `make bootstrap` writes as `operator` on `cli`. The setting writes at a sign-in that has no account yet, so its entries have the actor `anonymous` with the address, on `ui`. The grant at sign-in, and a withdrawal (`platform_admin.grant_withdrawn`), have the signing-in account as actor.

## Consequences

### Positive

- A new deployment can make its first admin with one environment variable and a Google sign-in.
- A machine with a shell needs one command, before or after the person signs in.
- Both paths share one mechanism, one transaction and one audit trail.

### Negative

- The sign-in gate now writes for one address, which it did not before. It still writes nothing for anyone else.
- `invitation.created` and `platform_admin.granted` entries do not say which path made them. The `platform_admin.grant_pending` entry before them does.

### Risks

- Anyone who controls the Google account named in `BOOTSTRAP_ADMIN_EMAIL` becomes the first admin of a new Lumen. The address must be in an allowed Workspace domain, so the Workspace admins control it.
- If the setting names an address before any admin exists and that person never signs in, the mark stays on the invitation. The session hook withdraws it once another admin exists.
- Granting at sign-in reads "ever had an admin" without a lock. A `make admin` that commits at the same moment can leave two admins. Both were chosen by the operator, so this is accepted.
- If `make bootstrap` runs while that person's first sign-in is in progress, the command may mark the address instead of granting at once. That person becomes admin at their next sign-in. Sessions are not refreshed, so they sign out and in again.
- If applying the grant fails at sign-in, the person is signed in without admin. The mark stays, and the next sign-in applies it.

## Alternatives considered

### Documentation only

Rejected. It leaves a hosted deployment with no way in.

### Let the first person to sign in become admin

Rejected. Anyone in an allowed domain could race for it.

### A separate pending-grant table

Rejected. The grant belongs to one address's sign-in, which the invitation row already holds, with its revocation.
