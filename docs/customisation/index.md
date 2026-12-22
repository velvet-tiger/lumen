---
title: Customisation
description: How an instance changes what Lumen shows, without editing core code. Start here.
status: active
updated: 2026-12-22
type: Index
---

# Customisation

A Lumen instance is an app with its own folder. Literad's is `apps/literad/`, and its choices are in `apps/literad/src/`. Core is two packages: `packages/server/` and `packages/web/`. The app passes its choices to core when it starts. Core never imports an app, and never names a brand, a workspace, a contracting entity or a starter tag. The design is in [ADR-0032](../adr/0032-lumen-as-npm-packages.md). The contract began in [ADR-0020](../adr/0020-lumen-as-a-starter-with-an-instance-folder.md).

An adopter changes `apps/literad/src/` and their own docs. An adopter does not change core files. Core files then merge cleanly from upstream.

## How the instance reaches core

These entry files are thin. Each one passes the instance to a core function.

| File | Calls | Runs for |
|---|---|---|
| `apps/literad/src/server/server.ts` | `startLumenServer({ instance, webDirectory })` | `npm start`, `make dev` |
| `apps/literad/src/server/worker.ts` | `startLumenWorker({ instance })` | `make worker` |
| `apps/literad/src/web/main.tsx` | `mountLumen({ brand })`, with `screens` and `panels` when it has any, and imports core's `styles.css` | The browser |

The commands have no entry file. `lumen` finds the instance through the `lumen` key in the app's `package.json`:

```json
"lumen": { "instance": "./src/server/instance.ts", "schema": "./src/server/db/schema.ts" }
```

`instance` names the module that exports `instance`. `schema` is only for `lumen db-generate-instance`. Leave it out if the instance has no tables of its own. An instance with a `schema` needs a `migrationsFolder`, and every command refuses a `schema` without one. `make migrate`, `make seed`, `make db-generate-instance` and the account targets are Literad's names for the same commands. In an app without a Makefile, read `make seed` in these guides as `npx --no-install lumen seed`, and `make invite EMAIL=person@example.com` as `npx --no-install lumen invite person@example.com`. Keep `--no-install`: without it, `npx` can fetch an unrelated npm package called `lumen` when this one is not installed. The [server package's README](../../packages/server/README.md) lists them all, and says how to set up a new app.

`apps/literad/src/server/instance.ts` gathers the server's values. `webDirectory` is an absolute path to the UI build. Every file in it is public, so never point it at another folder.

Core has five public entries, which are the `exports` in each package's `package.json`. An instance's files, its tests included, import these by name and nothing else from core. They never use a path into `packages/`. `packages/server/src/instance/coreImports.test.ts` checks that.

| Entry | For |
|---|---|
| `@velvet-tiger/lumen-server` | The entry functions, the core record types, and what [an instance's own record type](server.md#write-a-record-type), [its routes and tools](server.md#add-routes-and-tools-of-the-instances-own) and [its providers](server.md#point-at-items-in-another-system) need |
| `@velvet-tiger/lumen-server/schema` | The core tables [an instance's table](server.md#add-a-table-of-the-instances-own) may reference |
| `@velvet-tiger/lumen-server/testing` | [An instance's tests](server.md#test-the-instance) |
| `@velvet-tiger/lumen-web` | `mountLumen`, `parseBrand`, the `Brand` type, and what [an instance's own screens and panels](web.md) use |
| `@velvet-tiger/lumen-web/styles.css` | Tailwind, the design tokens and the fonts. [How to use it](brand.md#use-tailwind-classes) |

## Guides

| I want to change | Guide | State |
|---|---|---|
| The product name, the mark and the main colours | [`brand.md`](brand.md) | Built (VEL-587) |
| The seeded workspaces, the starter tags, the contracting entities, the record types, the rail and the instance's own tables | [`server.md`](server.md) | Built (VEL-584, VEL-585, VEL-586, VEL-589) |
| The instance's own REST routes and MCP tools | [`server.md`](server.md#add-routes-and-tools-of-the-instances-own) | Built (VEL-762) |
| The outside systems records point at, Kelpie included | [`server.md`](server.md#point-at-items-in-another-system) | Built (VEL-763) |
| The instance's own screens and record panels | [`web.md`](web.md) | Built (VEL-764) |

## Not yet in `apps/literad/src/`

None at present. The web reads the rail from the server since VEL-586. [`server.md`](server.md) lists what is not yet configurable.

VEL-584 defines the whole contract. Its brand slice is in [`brand.md`](brand.md), and its server slice in [`server.md`](server.md).

## Rules for changing an instance

1. Change files in `apps/literad/src/` and your own docs. Do not change core files to set a choice that has a guide here.
2. Keep every value typed. The app checks the brand when it loads. The server, the worker and every command check the rest when they start. A wrong value stops them and names the part of the instance and the field.
3. Run the checks in the guide for what you changed after each change.
4. Record your own choices in your own instance docs.

## Keeping this section true

When a choice moves into `apps/literad/src/`, add a guide, add its row to the first table, and remove it from the second. Update [`../plans/state-tracker.md`](../plans/state-tracker.md) in the same change.
