---
title: Lumen documentation
description: Start here. What each docs section holds, and where to find things.
status: active
updated: 2026-12-23
type: Index
---

# Lumen documentation

Lumen is a **context layer** for an organisation. It holds what the organisation knows about itself, for people in a web UI and for agents over MCP and REST. It comes as npm packages. An organisation builds its own app on them.

These docs are about Lumen itself. Each app keeps its own docs. Literad's are in [`apps/literad/docs/`](../apps/literad/docs/index.md).

## Sections

1. [`context/`](context/index.md): what Lumen is, and what its terms mean.
2. [`architecture/`](architecture/index.md): how Lumen is built.
3. [`adr/`](adr/index.md): architectural decision records.
4. [`releasing.md`](releasing.md): how to publish the packages.
5. [`customisation/`](customisation/index.md): how an app sets its name, colours, record types, routes and screens, without editing Lumen.

## Quick reference

| I want to | Go to |
|---|---|
| Set up a new app on Lumen | [`packages/server/README.md`](../packages/server/README.md) |
| Know the rules every change must follow | [`context/product.md`](context/product.md#rules-that-never-bend) |
| Know what a term means | [`context/domain.md`](context/domain.md) |
| See how the parts fit together | [`architecture/overview.md`](architecture/overview.md) |
| Change the product name, mark or colours | [`customisation/brand.md`](customisation/brand.md) |
| Change record types, the menu, routes, tools or outside systems | [`customisation/server.md`](customisation/server.md) |
| Add a page of your own, or a part of your own on a record | [`customisation/web.md`](customisation/web.md) |
| Find the code | [`AGENTS.md`](../AGENTS.md) has the layout |
| Update an app to a new version of Lumen | ["Update Lumen"](../packages/server/README.md#update-lumen) and [the changelog](../packages/server/CHANGELOG.md) |
| Publish a release | [`releasing.md`](releasing.md) |
| Record a decision | [`adr/template.md`](adr/template.md) |
| Know what is built, and what to work on next | [The state tracker](../apps/literad/docs/plans/state-tracker.md) |

## "The plan"

Lumen began as Literad's internal project. The ADRs and some code comments cite "the plan", its sections and its numbered decisions. That is [Literad's project plan](../apps/literad/docs/plans/plan.md). It still records decisions about Lumen.
