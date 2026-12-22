---
title: Lumen documentation
description: Start here. What each docs section holds, and where to find things.
status: active
updated: 2026-12-22
type: Index
---

# Lumen documentation

Lumen is the internal context layer for Literad and Nextrad. It holds the handbook, vendors, projects, systems and people, for people in a web UI and for agents over MCP and REST.

**Only the app scaffold is built.** These docs hold the plan and the decisions made so far. [`plans/state-tracker.md`](plans/state-tracker.md) says what exists.

## Sections

1. [`context/`](context/index.md): what Lumen is, and what its terms mean.
2. [`architecture/`](architecture/index.md): how Lumen is to be built.
3. [`adr/`](adr/index.md): architectural decision records.
4. [`plans/`](plans/index.md): the plan and the state tracker.
5. [`customisation/`](customisation/index.md): how an instance changes the name, mark, colours and other choices, without editing core code.

## Quick reference

| I want to | Go to |
|---|---|
| Know what is built, and what to work on next | [`plans/state-tracker.md`](plans/state-tracker.md) |
| Know what is decided and what is still open | [`plans/plan.md`](plans/plan.md) §12 and §13 |
| Know what a term means | [`context/domain.md`](context/domain.md) |
| Know the rules every change must follow | [`context/product.md`](context/product.md) "Rules that never bend" |
| See the target architecture | [`architecture/overview.md`](architecture/overview.md) |
| Change the product name, mark or colours | [`customisation/brand.md`](customisation/brand.md) |
| Add a page of your own, or a part of your own on a record | [`customisation/web.md`](customisation/web.md) |
| Find the code | `packages/server/` (the server), `packages/web/` (the UI) and `apps/literad/` (Literad's app). [`AGENTS.md`](../AGENTS.md) has the layout |
| Know how an instance is customised, and what is not yet configurable | [`customisation/index.md`](customisation/index.md) |
| Record a decision | [`adr/template.md`](adr/template.md), then the plan's §12 |

## Work tracking

Work is tracked in Linear: workspace **velvet-tiger**, team **Velvet-tiger** (key `VEL`), project **Lumen** (`P-VEL-8`), milestones L0 to L4. Ask the maintainer for access. Each issue says what done looks like, and lists the issues that block it. Name the issue in every commit message and pull request title, for example `VEL-515: Scaffold the app`.

## Material outside this repository

Some docs cite material that lives outside this repository, on the maintainer's machine. It will not exist in another clone, and code must never depend on it.

| Cited as | What it is |
|---|---|
| The Literad working folder | The folder that holds this repository at `projects/lumen/lumen`. Not version controlled. Not to be confused with the Literad *workspace* inside Lumen |
| Literad design (§9, §14) | The design of the Literad product, `docs/literad/design.md` in the Literad working folder |
| Kelpie docs | Kelpie's specs, in the Kelpie folder beside the Literad working folder (`~/working/velvet-tiger/kelpie`) |
| The Ravana codebase | `projects/ravana/ravana` in the Literad working folder. Its docs pattern (context, architecture, ADRs, plans, state tracker) is the one used here |
