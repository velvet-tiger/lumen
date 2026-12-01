---
title: Architecture overview
description: The target architecture for Lumen. A proposal, not a description of running code.
status: proposed
updated: 2026-11-28
type: Architecture
related:
  - ../plans/plan.md
  - ../adr/0001-new-application-not-built-on-kelpie.md
---

# Architecture overview

**Status: proposed.** Only the scaffold is built (VEL-515): the service, the worker, the database connection and `/healthz`. The rest of this page describes the target. Update it as the code lands, and mark anything still unbuilt.

## Shape

One service and one background worker, sharing a PostgreSQL database.

```
                 People (browser)        Agents (MCP clients, scripts)
                        │                          │
                        ▼                          ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ Lumen service                                                │
   │                                                              │
   │   UI (static)      REST /v1             MCP /mcp             │
   │        └────────────────┬────────────────────┘               │
   │                         ▼                                    │
   │   Auth: sessions, API keys, OAuth tokens  (Better Auth?)     │
   │                         ▼                                    │
   │   Service layer: records, links, revisions, search,          │
   │   guardrails. Knows nothing about HTTP                       │
   │                         ▼                                    │
   │   Data access: every query scoped to the caller's workspaces │
   └─────────────────────────┬────────────────────────────────────┘
                             ▼
                      PostgreSQL  ◄────  Worker (pg-boss jobs)
                                          Kelpie sync, reminders,
                                          text extraction
   Outside: Google (sign-in), Kelpie Cloud, object storage, email
```

## Rules the shape enforces

- **One service layer.** The UI, REST and MCP are thin adapters over it. Behaviour lives in the service layer, so all three surfaces behave the same.
- **Workspace scoping in one place.** The data-access layer adds the workspace filter. Routes and tools never build their own.
- **The type registry drives everything type-specific.** Validation, the OpenAPI document and MCP tool descriptions come from it. Adding a type should need no new routes or tools.
- **Writes are traceable.** Every write records a revision and an audit-log entry in the same transaction.
- **Effects at the edges.** Calls to Kelpie, email and storage go through small adapters passed in as dependencies, so the service layer can be tested without them.

## Stack (proposed)

| Layer | Proposal | Decided? |
|---|---|---|
| Language | TypeScript on Node | Proposed. Built in VEL-515 |
| Server | Hono | Proposed. Built in VEL-515 |
| Database | PostgreSQL with Drizzle | Proposed. Built in VEL-515 |
| Record storage | One generic records table with typed JSON fields | Decided: decision 21, ADR-0006 |
| Jobs | pg-boss | Proposed. Built in VEL-515 |
| Auth | Better Auth | Open: D2, VEL-513 |
| UI | React, Vite, React Router, Tailwind, shadcn/ui | Proposed. Built in VEL-515, with shadcn/ui added in VEL-523 |
| MCP | Official TypeScript MCP SDK, Streamable HTTP | Proposed |
| Tests | Vitest against real Postgres in Docker | Proposed. Built in VEL-515 |
| Hosting and region | Render Singapore, Fly.io Sydney, or another Australian host | Open: D4, VEL-511 |

The plan's §7 and §10 give the reasons.
