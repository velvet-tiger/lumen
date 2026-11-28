---
title: State tracker
description: What is built, what is decided, and what to work on next. Living checklist against the Linear issues.
status: active
updated: 2026-11-28
type: Plan
related:
  - plan.md
---

# State tracker

Last evaluated 2026-11-28.

Tick an item only when its work exists and is verified: code that builds and is tested, or a decision recorded in the plan's §12. Update this file in the same change as the work.

- `[x]` done and verified
- `[~]` partly done. The line says what is missing
- `[ ]` not started

## Snapshot

**The app scaffold is built (LIT-9).** It has a Hono server, Postgres with Drizzle migrations, a pg-boss worker, a React UI and `/healthz`, with tests against real Postgres. The app shell (LIT-17) runs on a placeholder session. Nothing a user can do yet: no sign-in, workspaces or records. The plan is agreed in outline, with four decisions and one question still open.

## What to work on next

These issues have nothing left blocking them:

1. **LIT-7: Spike on Better Auth (D2).** Blocks sign-in, workspaces and everything after them.
2. **LIT-10: Run CI on every push.** The commands it needs now exist.
3. **LIT-5: Decide the hosting region (D4).** Blocks the staging deploy and attachments.
4. **LIT-19: Decide how records are stored (D3).** Blocks the record engine in L1. Can start now.

## Open decisions

| Decision | Issue | Blocks |
|---|---|---|
| D2: auth library | LIT-7 | Sign-in, workspaces, API keys, OAuth |
| D3: record storage | LIT-19 | The record engine and everything in L1 |
| D4: hosting region | LIT-5 | Staging, attachments, and choosing every vendor that holds Lumen data |
| D5: which agent writes need approval | LIT-59 | Proposals (L4) |
| Q11: Kelpie workspace mapping | LIT-48 | The Kelpie connection (L3) |

## L0: Foundation

- [ ] LIT-5 Decide the hosting region (D4)
- [x] LIT-6 Decide where the repository lives (D6). Decided as decision 15: `literad/lumen` on GitHub. The Linear issue is still open
- [~] LIT-7 Spike: confirm Better Auth covers Lumen's auth needs (D2). The docs review is recorded in ADR-0002, provisional. Missing: a pinned version checked against the npm package, and one combined test of all five needs.
- [x] LIT-8 Set up the repository and agent docs
- [x] LIT-9 Scaffold the app: server, UI, database and tests. `make setup` on a fresh copy, then `make test`, `make typecheck` and `make lint`, all pass. No app tables yet: they wait on D3
- [ ] LIT-10 Run CI on every push
- [ ] LIT-11 Deploy Lumen to staging
- [ ] LIT-12 Google Workspace sign-in, invitation only
- [ ] LIT-13 Audit log
- [ ] LIT-14 Break-glass passkey sign-in for the platform admin
- [ ] LIT-15 Workspaces, roles and workspace isolation
- [ ] LIT-16 Admin screens: workspaces, invitations and members
- [~] LIT-17 App shell and workspace switcher. Shell, switcher, account menu, tokens and component kit are built and tested, on laptop and phone. Missing: real data. The session is a placeholder until LIT-12 (sign-in) and LIT-15 (workspaces), so "sees only their workspaces" is not yet true. The placeholder ships in `make build` output with only a visible badge, so swap it before any deploy. Also needs the design review before L1 screens build on it
- [ ] LIT-18 Access-review export

## L1: Records and handbook

- [ ] LIT-19 Decide how records are stored (D3)
- [ ] LIT-20 Record engine
- [ ] LIT-21 Revisions, history and revert
- [ ] LIT-22 Links between records, including across workspaces
- [ ] LIT-23 Capabilities taxonomy
- [ ] LIT-24 Attachments
- [ ] LIT-25 REST API v1 for records, with OpenAPI
- [ ] LIT-26 Record screens: list, detail and edit
- [ ] LIT-27 Handbook: Page type and handbook tree
- [ ] LIT-28 Vendor type
- [ ] LIT-29 Project type
- [ ] LIT-30 System type
- [ ] LIT-31 Person type: the people directory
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
