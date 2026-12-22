---
title: Customisation
description: How an app changes what Lumen shows and does, without editing Lumen. Start here.
status: active
updated: 2026-12-23
type: Index
---

# Customisation

Lumen is npm packages. Your **app** is a folder of your own that installs them. Its **instance** holds your choices: the workspaces, record types, menu, name and colours, and any code of your own. Your app passes the instance to Lumen when it starts. You change your app and never Lumen's files, so an update is a new version of the packages. ["Update Lumen"](../../packages/server/README.md#update-lumen) has the steps.

To set up a new app, follow the [server package's README](../../packages/server/README.md#set-up-an-app). These guides go further into each part. Their paths start from your app's folder.

The design is in [ADR-0032](../adr/0032-lumen-as-npm-packages.md). In these guides, **core** means Lumen's packages.

Literad's app is in this repository, at `apps/literad/`. Read it as a larger example. [Its own docs](../../apps/literad/docs/customising.md) say what is particular to it.

## How the instance reaches core

These entry files are thin. Each one passes your choices to a core function.

| File | Calls | Runs for |
|---|---|---|
| `src/server/server.ts` | `startLumenServer({ instance, webDirectory })` | The web service |
| `src/server/worker.ts` | `startLumenWorker({ instance })` | The background jobs |
| `src/web/main.tsx` | `mountLumen({ brand })`, with `screens` and `panels` when you have any | The browser |

`webDirectory` is an absolute path to the UI build. Every file in it is public, so never point it at another folder.

The commands have no entry file. `lumen` finds the instance through the `lumen` key in your `package.json`:

```json
"lumen": { "instance": "./src/server/instance.ts", "schema": "./src/server/db/schema.ts" }
```

`instance` names the module that exports `instance`. `schema` is only for `lumen db-generate-instance`. Leave it out if you have no tables of your own. An instance with a `schema` needs a `migrationsFolder`, and every command refuses a `schema` without one.

Run a command as `npx --no-install lumen seed`. Keep `--no-install`: without it, `npx` can fetch an unrelated npm package called `lumen` when this one is not installed. The [README](../../packages/server/README.md#the-lumen-command) lists the commands.

## What you may import

Core has five public entries. Your app's files, its tests included, import these by name and nothing else from core. Anything else can change in any release.

| Entry | For |
|---|---|
| `@velvet-tiger/lumen-server` | The start functions, the core record types, and what [a record type](server.md#write-a-record-type), [routes and tools](server.md#add-routes-and-tools-of-your-own) and [providers](server.md#point-at-items-in-another-system) of your own need |
| `@velvet-tiger/lumen-server/schema` | The core tables [a table of yours](server.md#add-a-table-of-your-own) may reference |
| `@velvet-tiger/lumen-server/testing` | [Your tests](server.md#test-the-instance) |
| `@velvet-tiger/lumen-web` | `mountLumen`, `parseBrand`, the `Brand` type, and what [your own screens and panels](web.md) use |
| `@velvet-tiger/lumen-web/styles.css` | Tailwind, the design tokens and the fonts. [How to use it](brand.md#use-tailwind-classes) |

## Guides

| I want to change | Guide |
|---|---|
| The product name, the mark and the main colours | [`brand.md`](brand.md) |
| The workspaces, tags, contracting entities, record types, layouts and menu | [`server.md`](server.md) |
| Tables of my own | [`server.md`](server.md#add-a-table-of-your-own) |
| REST routes and MCP tools of my own | [`server.md`](server.md#add-routes-and-tools-of-your-own) |
| The outside systems records point at, Kelpie included | [`server.md`](server.md#point-at-items-in-another-system) |
| Screens and record panels of my own | [`web.md`](web.md) |

## Rules for changing an instance

1. Never edit an installed package. If something you need has no setting, ask for one in Lumen.
2. Keep every value typed. The page checks the brand when it loads. The server, the worker and every command check the rest when they start. A wrong value stops them and names the part of the instance and the field.
3. Run the checks in the guide for what you changed.
4. Record your own choices in your own docs.

## Keeping this section true

When an app can set something new, add it to the guide it belongs in and to the table above. Update the packages' READMEs in the same change. Their code blocks are the app that `make verify-packages` builds.
