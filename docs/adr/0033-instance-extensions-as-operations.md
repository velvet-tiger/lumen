---
title: "ADR-0033: An instance's REST routes and MCP tools, declared as operations"
status: proposed
date: 2026-12-22
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0016-stateless-mcp-endpoint-with-bearer-tokens.md
  - 0018-idempotency-keys-and-link-provenance.md
  - 0032-lumen-as-npm-packages.md
  - ../customisation/server.md
---

# ADR-0033: An instance's REST routes and MCP tools, declared as operations

## Status

Proposed. The code is built and tested (VEL-762). The owner still has to confirm the interface, because it becomes public API when the packages are published.

## Context

ADR-0032 gives an instance three extension points. The first is REST routes and MCP tools. It sets the rules: routes under `/v1/ext/<namespace>/`, the same guards as core's routes, no tool without a route, scoped data access only, and an audit entry in the same transaction as each write.

It leaves the interface open. The simplest one would let an instance pass Hono routes and MCP tools. Core would then have to trust each route to check the workspace, the role, the origin and the provenance. A route that forgot one would leak or change another workspace's rows.

## Decision

### An extension declares operations

An operation has a name, an access (`read` or `write`), one route, its input, its own refusal codes and a `run` function. It may also have a tool title and description. Core builds the route and the tool from that one declaration. So a tool with no route cannot be written, and the two cannot behave differently.

The extension never sees a request, an MCP message or a database handle. It gets a caller, a workspace core has already resolved, and helpers bound to both.

### Workspace operations only

Every operation works in one workspace. The route names it by slug and the tool by `workspace_id`. Core resolves it and the caller's role before the extension's code runs.

### Scoped data access

- `packages/server/src/db/extensionData.ts` runs every statement on an extension's tables. The workspace condition comes from one function, `withinExtensionWorkspace` in `workspaceScope.ts`. It puts the extension's own condition in parentheses, because Drizzle's `and()` does not. Without them a raw `a or b` would read every workspace.
- An extension lists its tables. Each has a NOT NULL `workspaceId` that references `workspace`. The helpers accept no other table.
- A write locks the caller's membership and checks the role again. It commits with its audit entry, or not at all.
- A constraint that breaks becomes a refusal only when the write names it. The extension never sees a driver error.

### Core's services

An extension may call core's record, link and search services, narrowed to a few methods. They accept only the caller core gave the running operation, and only until it ends. In an operation declared `read` they refuse to write. A `GET` made with a session cookie has no Origin check, so a link on another site could otherwise start a write.

### One audit event

The audit registry is closed, and stays closed. It gains one event, `extension.changed`, with the extension's namespace and a fixed action name. The change summary and sources are not in the audit log, because it holds no free text. An extension stores them itself, or passes them to a record service.

### Start-up checks

`checkServerInstance` checks every extension with the rest of the instance and reports every problem at once. `createServices` therefore runs once at that check, also for commands. Core's services answer only after the server has started.

### Left out

These are not in this version. Each can be added without changing an extension written now.

- Operations across workspaces, or for platform admins.
- Background jobs and webhooks.
- File downloads and streamed answers.
- Idempotency keys. An extension uses a unique constraint.
- A record write and a table write in one transaction.
- An audit entry for each row. One write makes one entry.

## Consequences

### Positive

- An extension cannot forget the workspace, the role, the origin, the rate limit or the audit entry.
- REST and MCP stay the same by construction.
- Core can change Hono or the MCP SDK without breaking an extension.

### Negative

- An extension can do only what an operation can express. Anything else waits for a new version of this interface.
- Zod and Drizzle's table types are part of the public API. An app must install the versions the server depends on.
- The bookings extension in the fixture instance is one more thing core's tests rely on.

### Risks

- **An extension is trusted code.** It runs in the server's process. One that opens its own database connection bypasses everything here. So does a `where` with a subquery on another table, for the rows inside it. Only code review catches these, and the guide says so.
- **A unique constraint can reveal another workspace's value** when it leaves out `workspaceId`. The guide says to include it. Start-up does not check it.

## Alternatives considered

### The instance passes Hono routes and MCP tools

Not chosen. Each route would have to repeat core's checks, and nothing would show that one was missing. Hono and the MCP SDK would become public API.

### The extension gets a scoped transaction it can run any query on

Not chosen. Nothing can hold an arbitrary query to one workspace without row-level security in Postgres, which Lumen does not use.

### Each extension adds its own audit events

Not chosen. The registry is typed and closed, so each event's details are known not to hold personal data.

## References

- [ADR-0032](0032-lumen-as-npm-packages.md), "The three extension points"
- [The guide](../customisation/server.md#add-routes-and-tools-of-the-instances-own)
- `packages/server/src/extensions/`, `packages/server/src/db/extensionData.ts`
