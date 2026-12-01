---
title: "ADR-0015: API keys belong to a person"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0003-workspaces-on-better-auth-organization-plugin.md
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0014-workspace-api-keys-on-the-api-key-plugin.md
---

# ADR-0015: API keys belong to a person

## Status

Accepted on 2026-11-30. Replaces ADR-0014's model of a key owned by a workspace. ADR-0014's choice of Better Auth's API key plugin, and its rule that Lumen creates the key's row itself, still stand.

## Context

ADR-0014 made each key belong to one workspace. An owner created it, and it acted as an editor or viewer there. The UI put the keys in each workspace's Settings.

The owner of a workspace then asked for keys that belong to a person. A key is a person's credential. It should go when the person goes, and it should follow the person's access rather than a workspace's.

## Decision

1. **A key belongs to the person who made it.** The table is `api_key`. Migration 0019 renames `workspace_api_key` and replaces its `workspace_id` with `account_id`, the person. The plugin's `referenceId` now means the person, and the plugin's model name is `apiKey`.
2. **A key acts for its person in every workspace the person is in.** The effective role in a workspace is the lower of two: the key's role, and the person's role there. The key's role is editor or viewer, and it is a ceiling. The function is `roleWithinKey` in `src/server/db/workspaceScope.ts`.
3. **Any signed-in person can make a key,** provided they are a member of at least one workspace. A key never grants more than its person has, so no member is refused for having a lower role than the key.
4. **A key stops at once when its person loses access.** The scope reads the person's memberships on each request, and a revoked key reads nothing. A person removed from one workspace loses that workspace through the key at its next request.
5. **Revoking disables a key and keeps its row.** The person revokes their own keys. An owner of a workspace revokes a key whose person is a member of that workspace. The revoke is audited with that workspace's id.
6. **Owners see the keys of their workspace's members.** The list shows each key's person, name, role and last use. An owner can revoke any of those keys. Nobody else sees them.
7. **A key still cannot manage keys.** The routes for making, listing and revoking a person's keys take the session cookie only. The route matrix test checks that every other route refuses a key.
8. **Audit entries name the person.** Key events record the key's id, and the person's account id as the actor. A workspace id is set only on an owner's revoke.
9. **Keys made before migration 0019 reach nothing.** They were made for a workspace and have no person, so the migration clears their `account_id`. It keeps their rows.

### Amendment, 2026-12-01 (VEL-543)

Decision 4 said a key stops at once when its person loses access, but only a lost membership did that. A person whose access was revoked (`make revoke` or the admin screens), or whose domain left `AUTH_ALLOWED_DOMAINS`, kept working keys. `authenticate` in `src/server/services/apiKeys.ts` now applies the session re-check (`assessSession`) to the key's person on every request. The key is refused, not disabled, so reinstating the person brings it back.

## Consequences

### Positive

- A key follows its person. A person who leaves a workspace takes the key's access there with them, with no separate clean-up.
- The owner's view and revoke cover the members' keys in one place, in the workspace's Settings.
- The per-key role keeps a key from granting more than the person has. A viewer's editor key gets viewer rights.

### Negative

- A key reaches every workspace the person is in. A stolen key therefore reaches more than one workspace, though never more than its person's roles. Revoking the key is the only stop.
- Owners can revoke a key that also reaches workspaces they do not own, because the key's person is a member of theirs. This follows from the choice that a key reaches every workspace.
- The scope query now reads memberships on each request, through one more join. `src/server/db/workspaceScope.ts` is still the only place that decides what a key reaches.

### Risks

- Legacy rows keep a `role` and `last_four` but no person. They are dead and harmless, and the UI never lists them. Dropping them needs a decision.
- Migration 0019 was written by hand, because drizzle-kit asks about table renames only on a TTY. Its snapshot was checked with `drizzle-kit generate`, which reports no changes.
- The migration is not yet in staging or production, so nothing deployed needs a data step (VEL-517 is open).

## Alternatives considered

### Keep the key on a workspace, and add a person field

A key would belong to a workspace and name a person as its creator. The person would still be tied to one workspace, and access would still follow the workspace. This was rejected because it keeps the model ADR-0014 chose and does not give the key the person's access.

### Scopes instead of a role ceiling

A key would carry a list of workspaces and a role for each. This is finer, and plan §3 mentions scopes as optional. It needs a UI that picks workspaces at creation, and a new table. The owner chose a key that reaches every workspace its person is in, so this was deferred.
