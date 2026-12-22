---
title: Customisation
description: How an instance changes what Lumen shows, without editing core code. Start here.
status: active
updated: 2026-12-22
type: Index
---

# Customisation

A Lumen instance keeps its own choices in `src/instance/`. It passes them to core when it starts. Core never imports `src/instance/`, and never names a brand, a workspace, a contracting entity or a starter tag. The design is in [ADR-0032](../adr/0032-lumen-as-npm-packages.md). The contract began in [ADR-0020](../adr/0020-lumen-as-a-starter-with-an-instance-folder.md).

An adopter changes `src/instance/` and their own docs. An adopter does not change core files. Core files then merge cleanly from upstream.

## How the instance reaches core

These entry files are thin. Each one passes the instance to a core function.

| File | Calls | Runs for |
|---|---|---|
| `src/instance/server/server.ts` | `startLumenServer({ instance, webDirectory })` | `npm start`, `make dev` |
| `src/instance/server/worker.ts` | `startLumenWorker({ instance })` | `make worker` |
| `src/instance/server/command.ts` | `runLumenCommand({ instance, argv })` | `make migrate`, `make seed` and the account commands |
| `src/instance/web/main.tsx` | `mountLumen({ brand })` | The browser |

`src/instance/server/instance.ts` gathers the server's values. `webDirectory` is an absolute path to the UI build. Every file in it is public, so never point it at another folder.

Core has four public entries. An instance's files, its tests included, import these and nothing else from core. `src/server/instance/coreImports.test.ts` checks that.

| Entry | For |
|---|---|
| `src/server/index.ts` | The entry functions, the core record types, and what [an instance's own record type](server.md#write-a-record-type) needs |
| `src/server/schema.ts` | The core tables [an instance's table](server.md#add-a-table-of-the-instances-own) may reference |
| `src/server/testing/index.ts` | [An instance's tests](server.md#test-the-instance) |
| `src/web/index.ts` | `mountLumen`, `parseBrand` and the `Brand` type |

## Guides

| I want to change | Guide | State |
|---|---|---|
| The product name, the mark and the main colours | [`brand.md`](brand.md) | Built (VEL-587) |
| The seeded workspaces, the starter tags, the contracting entities, the record types, the rail and the instance's own tables | [`server.md`](server.md) | Built (VEL-584, VEL-585, VEL-586, VEL-589) |

## Not yet in `src/instance/`

None at present. The web reads the rail from the server since VEL-586. [`server.md`](server.md) lists what is not yet configurable.

VEL-584 defines the whole contract. Its brand slice is in [`brand.md`](brand.md), and its server slice in [`server.md`](server.md).

## Rules for changing an instance

1. Change files in `src/instance/` and your own docs. Do not change core files to set a choice that has a guide here.
2. Keep every value typed. The app checks the brand when it loads. The server, the worker and every command check the rest when they start. A wrong value stops them and names the part of the instance and the field.
3. Run the checks in the guide for what you changed after each change.
4. Record your own choices in your own instance docs.

## Keeping this section true

When a choice moves into `src/instance/`, add a guide, add its row to the first table, and remove it from the second. Update [`../plans/state-tracker.md`](../plans/state-tracker.md) in the same change.
