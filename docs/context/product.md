---
title: Product
description: What Lumen is, who uses it, what it holds and does not hold, and the rules every change must follow.
status: active
updated: 2026-12-23
type: Context
related:
  - domain.md
  - ../adr/0032-lumen-as-npm-packages.md
---

# Product

Lumen is a **context layer** for an organisation. It holds what the organisation knows about itself: its handbook, vendors, contracts, projects, systems and people, and its compliance records.

People read and edit it in a web UI. Agents read and edit it over MCP and a REST API.

## How it is used

Lumen is npm packages. An organisation builds an **app** on them. The app passes in its **instance**: the workspaces, record types, menu, name and colours, and any routes, tools and screens of its own. Lumen's code names no organisation ([ADR-0032](../adr/0032-lumen-as-npm-packages.md)).

An app is an internal tool, for the organisation's own staff and their agents. Only invited people can sign in.

## What it holds

| Lumen holds | It does not hold |
|---|---|
| A handbook, as a tree of pages | Secrets, credentials or API keys |
| Vendors and contracts | HR data: pay, leave, performance |
| Projects, and the systems built for them | Patient data |
| Internal people, as a directory | Copies of external people and companies. Those stay in a CRM, and a record points at them |
| Compliance obligations, controls and evidence | |

## Rules that never bend

- **No patient data, secrets, credentials or HR data**, anywhere: records, seed data, fixtures, docs, commits. A record may say *where* a secret lives, never the secret. A secret Lumen must send again is stored sealed, and only where an ADR names it (ADR-0024, ADR-0028).
- **One API for everyone.** The UI, REST and MCP call the same service layer. There are no UI-only endpoints and no MCP-only behaviour.
- **Workspace isolation in one place.** Every workspace-owned row carries a workspace id. The data-access layer scopes every query. A record in a workspace the caller can't reach answers "not found".
- **Every change is traceable.** Each revision records who made it, through which surface, a summary and its sources. An agent's write must include a summary and sources.
- **An outside system keeps its own data.** Lumen points at an item there, and keeps only a small cached snapshot (ADR-0026).
- **Don't invent an outside system's behaviour.** Say what was verified, what was read in its docs, and what was assumed.
- **Don't write an inference as a decision.** Mark it as a proposal or an assumption, or ask.
- **Lumen names no app.** A brand, workspace, contracting entity or tag belongs in an instance.
