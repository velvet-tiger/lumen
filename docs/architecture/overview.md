---
title: Architecture overview
description: How Lumen is built. Its packages, its two services and the rules their shape enforces.
status: active
updated: 2026-12-23
type: Architecture
related:
  - ../adr/0032-lumen-as-npm-packages.md
  - ../adr/0006-one-generic-records-table.md
---

# Architecture overview

## Packages and apps

| Part | Holds |
|---|---|
| `packages/server/` (`@velvet-tiger/lumen-server`) | The REST API, the MCP endpoint, the job worker, the migrations and the `lumen` command |
| `packages/web/` (`@velvet-tiger/lumen-web`) | The React UI, as a library |
| `packages/better-auth-oauth-provider/` | Lumen's fork of Better Auth's OAuth provider (ADR-0019, ADR-0032) |
| An app, such as `apps/literad/` | An instance, and thin entry files that pass it to the packages |

An app imports the packages by name. The packages never import an app, and the server and the UI never import each other. Together, the packages are called **core**.

## Shape

An app runs one web service and one background worker. They share a PostgreSQL database.

```
            People (browser)        Agents (MCP clients, scripts)
                   │                          │
                   ▼                          ▼
┌──────────────────────────────────────────────────────────────────┐
│ Web service                                                      │
│                                                                  │
│   UI (static)         REST /v1               MCP /mcp            │
│        └───────────────────┬─────────────────────┘               │
│                            ▼                                     │
│   Auth: sessions, API keys, OAuth tokens (Better Auth)           │
│                            ▼                                     │
│   Services: records, links, tags, handbook, revisions, search,   │
│   attachments, coverage. They know nothing about HTTP            │
│                            ▼                                     │
│   Data access: every query scoped to the caller's workspaces     │
└────────────────────────────┬─────────────────────────────────────┘
                             ▼
                        PostgreSQL  ◄────  Worker (pg-boss jobs)

Outside: Google (sign-in), an S3-compatible object store,
and the systems an instance's providers read, such as Kelpie Cloud
```

## Rules the shape enforces

- **One service layer.** The UI, REST and MCP are thin adapters over it. Behaviour lives in the service layer, so all three behave the same.
- **Workspace scoping in one place.** The data-access layer adds the workspace filter. Routes and tools never build their own.
- **The type registry drives everything type-specific.** Validation, the forms, the record pages and the MCP tool descriptions come from it. A new type needs no new route, tool or migration (ADR-0006).
- **Writes are traceable.** Every record write makes a revision and an audit entry in the same transaction (ADR-0004, ADR-0013).
- **Effects at the edges.** Calls to outside systems and storage go through small adapters passed in as dependencies, so the services can be tested without them.
- **Core checks the instance.** The web service, the worker and every command check it before they open the database. A bad value stops them and is named.

## What an instance can add

| Part | How | Decision |
|---|---|---|
| Workspaces, tags, contracting entities, record types, layouts, the menu | Plain values in the instance | ADR-0029, ADR-0032 |
| Tables | Its own migrations, which run after core's | ADR-0032 |
| REST routes and MCP tools | Operations in an extension | ADR-0033 |
| Outside systems records point at | External reference providers | ADR-0026 |
| Pages and parts of a record's page | Screens and panels | ADR-0034 |

The guides are in [`../customisation/`](../customisation/index.md).

## Stack

| Layer | Choice |
|---|---|
| Language | TypeScript on Node 24 or later. Node runs the `.ts` files directly in this repository |
| Server | Hono |
| Database | PostgreSQL 18, with Drizzle |
| Record storage | One generic records table with typed JSON fields (ADR-0006) |
| Jobs | pg-boss, in a separate worker process |
| Auth | Better Auth, with Google sign-in only. Provisional: ADR-0002, VEL-513 |
| UI | React, Vite, React Router, Tailwind, shadcn/ui |
| MCP | The official TypeScript SDK, over stateless Streamable HTTP (ADR-0016) |
| Search | Postgres full-text search (ADR-0022) |
| Object storage | Any S3-compatible store (ADR-0023) |
| Tests | Vitest, against real Postgres in Docker |

Where an app is hosted is its own choice.

## Not built yet

[The state tracker](../../apps/literad/docs/plans/state-tracker.md) lists what is built and what is next. An app behind a proxy tells Lumen how to find a client's IP address with `TRUSTED_PROXIES` or `CLIENT_IP_HEADER` (VEL-789). The rule is in `packages/server/src/auth/clientIp.ts`. No deployment has tried it behind a real host's proxy yet (VEL-517).
