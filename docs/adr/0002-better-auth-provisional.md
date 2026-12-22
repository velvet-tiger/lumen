---
title: "ADR-0002: Better Auth as the auth library (provisional)"
status: proposed
date: 2026-11-28
type: ADR
supersedes: ~
superseded-by: ~
related:
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0002: Better Auth as the auth library (provisional)

## Status

Proposed, 2026-11-28. Provisional.

The result comes from a docs review only. Nothing has been installed or run. The decision is not yet recorded in the plan's §12, and D2 stays open. VEL-513 stays in progress.

## Context

Lumen needs five auth capabilities from one library and one pinned version:

1. Google sign-in, limited to our Google Workspace domains and to invited addresses.
2. A passkey sign-in for one break-glass admin account.
3. Organisations as workspaces, with members, roles and invitations.
4. API keys owned by a workspace, not a user.
5. An OAuth 2.1 authorisation server for MCP clients, with PKCE, dynamic client registration and protected resource metadata.

Plan §7.4 proposes Better Auth. Its MCP and OAuth plugins changed shape between 1.6, 1.7 and the 1.8 beta. Four issues depend on this decision: VEL-518, VEL-521, VEL-542 and VEL-550.

VEL-513 asks for a pinned version and a write-up. This ADR is the write-up of the docs review. The combined test is still missing.

## Decision

Use Better Auth as the proposed auth library, subject to two conditions:

- One exact version is pinned after its npm package is checked.
- One combined test passes for all five needs, including Claude Code as an MCP client.

Until both conditions hold, this decision is provisional.

## Docs review

What the docs state, as of 2026-11-28:

| Need | Verdict | Basis |
|---|---|---|
| Google, Workspace domain | Yes | `hd` in `socialProviders.google`. Tokens without the claim are rejected. |
| Google, invited addresses | Gap | Not stated in the docs. Our code must enforce it. |
| Passkey, one admin | Partial | Passkey registration needs a live session by default. Sign-in cannot name one account. Logging each use is not stated. |
| Organisations | Yes | Default roles owner, admin and member, plus custom roles. One-address invitations. Only the invited email can accept. |
| API keys owned by a workspace | Yes | `references: "organization"` on the API key plugin. Keys hashed by default. Per-key permissions. Revocation. "Shown once" is implied, not stated. |
| OAuth 2.1 for MCP | Yes, with conditions | See below. |

Sources: [Google](https://better-auth.com/docs/authentication/google), [Organization](https://better-auth.com/docs/plugins/organization), [API key reference](https://better-auth.com/docs/plugins/api-key/reference), [Passkey](https://better-auth.com/docs/plugins/passkey), [MCP](https://better-auth.com/docs/plugins/mcp), [OAuth Provider](https://better-auth.com/docs/plugins/oauth-provider). The beta pages agree on these points. They carry a banner that the version is 1.8 beta.

Conditions for the MCP capability:

- The `mcp()` plugin needs the JWT plugin. Tokens bound to a resource are JWTs. Kelpie's spec rules out JWT access tokens, so this difference needs a decision.
- The resource URL must use HTTPS, with no query, fragment or credentials. Local testing needs TLS or a tunnel.
- Dynamic client registration is off by default. Turning it on lets anyone register a client. Client ID metadata documents are the recommended route.
- Refresh tokens rotate. A replayed token can succeed within 30 seconds by default. Setting `refreshTokenReuseInterval` to 0 disables that window. *Amended 2026-12-01 (VEL-550, ADR-0019):* in `@better-auth/oauth-provider` 1.7.28 the default is 0; Lumen sets 30 seconds, by the owner's decision.
- The docs require the MCP 2026-07-28 profile and SDK v2. They also set `legacy: "reject"`. Whether Claude Code supports that profile is not checked.
- If a JWKS refetch fails, a key set under 10 minutes old still verifies tokens.
- DPoP replay records stay in memory by default. That is unsafe across several server instances.

Version question: the stable docs state no version. They say `mcp()` replaces `oauthProvider()`. The docs do not show which npm release has which shape. npm lists `latest` as 1.7.28 and `beta` as 1.8.0-beta.11.

## Consequences

### Positive

- Organisations, workspace API keys and the Google domain limit come from the library.
- The MCP plugin covers the required OAuth 2.1 pieces on paper: protected resource metadata, authorisation server metadata and PKCE.

### Negative

- The invited-address check and the one-admin passkey rule are our code.
- MCP access tokens are JWTs. This differs from Kelpie's design.
- Dynamic client registration and the refresh window need explicit configuration.

### Risks

- The version shape is unclear until the npm package is checked.
- The beta may change before we pin a version.
- The combined behaviour is unproven. Pieces that work alone may not work together.
- Claude Code may not support the required MCP profile.
- Passkey use logging is not documented. The audit requirement in plan §3 needs a hook or our own check.

## Alternatives considered

None evaluated yet. If the combined test fails, a follow-up ADR records the alternative.

## References

- Plan §3, §7.4 and §12 (decision D2): [plan.md](../../apps/literad/docs/plans/plan.md)
- VEL-513: https://linear.app/velvet-tiger/issue/VEL-513/spike-confirm-better-auth-covers-lumens-auth-needs-d2
- npm dist-tags for `better-auth`, read 2026-11-28.
- Better Auth docs, linked in the docs review table above.
- Kelpie MCP OAuth spec, in the Kelpie docs folder on the maintainer's machine.
