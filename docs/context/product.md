---
title: Product
description: What Lumen is, who uses it, what it holds and does not hold, and the rules every change must follow.
status: active
updated: 2026-11-28
type: Context
related:
  - ../plans/plan.md
  - domain.md
---

# Product

Lumen is the internal **context layer** for Literad and Nextrad. It holds what the company knows about itself: the handbook, the vendors it buys from, the projects it runs, the systems it builds, and its people.

People read and edit it in a web UI. Agents read and edit it over MCP and a REST API. Agents also build and maintain Lumen's own code.

The detail is in the plan. This page is the short version.

## Who it is for

- About 5 staff at first, across Literad and Nextrad.
- Agents working for those staff, and scheduled agents that keep the content current.

Literad and Nextrad are separate legal entities. There is no parent entity.

## What it holds

| Lumen holds | It does not hold |
|---|---|
| The company handbook (Lumen's is canonical) | Patient data or clinical captures |
| Vendors, with contracts and due diligence | Secrets, credentials or API keys |
| Projects and the systems built for them | HR data: pay, leave, performance. That is in Xero |
| Internal people, as a directory | External people and companies. Those are in Kelpie Cloud |
| Later: compliance obligations, controls and evidence | Operational data of the Literad product |

Lumen is not part of the Literad product. Literad's operators never see it.

## Rules that never bend

- **No patient data, secrets, credentials or HR data**, anywhere: records, seed data, fixtures, docs, commits. A record may say *where* a secret lives, never the secret.
- **One API for everyone.** The UI, REST and MCP call the same service layer. There are no UI-only endpoints and no MCP-only behaviour.
- **Workspace isolation in one place.** Every workspace-owned row carries a workspace id. The data-access layer scopes every query. A record in a workspace the caller can't reach answers "not found".
- **Every change is traceable.** Each revision records who made it, through which surface, a summary, and its sources. Agent writes must include a summary and sources.
- **Kelpie owns external relationships.** Lumen links to Kelpie records and keeps only a small cached snapshot.
- **Don't invent a vendor's behaviour.** For Better Auth, Kelpie Cloud, the host or any other outside system, say what was verified, what was read in their docs, and what was assumed.
- **Don't write an inference as a decision.** Mark it as a proposal or an assumption, or ask.
- **Build ready for compliance.** No programme is running yet, but design for the Privacy Act and APPs, vendor due diligence and ISO 27001 (plan §5.6).

## Workspaces

Three to start: **Company**, **Nextrad** and **Literad**. Records can link across them. See the plan's §3.

## Where to read more

| Topic | Plan section |
|---|---|
| Accounts, workspaces and roles | §3 |
| Record types and their fields | §5 |
| Compliance readiness | §5.6 |
| UI, REST and MCP | §7 |
| Kelpie integration | §8 |
| Built for agents | §9 |
| Stack and hosting | §10 |
| Phases L0 to L4 | §11 |
| Decisions and open questions | §12, §13 |
