---
title: Customise Literad's app
description: What is particular to apps/literad when you follow Lumen's customisation guides.
status: active
updated: 2026-12-23
type: Guide
---

# Customise Literad's app

Follow [Lumen's customisation guides](../../../docs/customisation/index.md). Their paths start from the app's folder, so `src/server/settings.ts` there is `apps/literad/src/server/settings.ts` here. This page has the differences.

## Commands

Run `make` from the repository root. Each target runs the source of the packages, not a build of them.

| The guides say | Here |
|---|---|
| `npx --no-install lumen migrate` | `make migrate` |
| `npx --no-install lumen seed` | `make seed` |
| `npx --no-install lumen db-generate-instance` | `make db-generate-instance` |
| `npx --no-install lumen db-generate-instance --custom --name add_guard` | `npm run db:generate:instance -- --custom --name add_guard` |
| `npx --no-install lumen invite <email>`, and the other account commands | `make invite EMAIL=<email>`. `make help` lists the rest |
| Check the types, build the UI, run your tests | `make typecheck`, `make lint`, `make build`, `make test` |
| Test your migrations on a new database | `make reset`, then `make test`. `make reset` deletes the local database and stored files |

`make test` starts Postgres, so Docker must be running.

## What this app has

| Part | State |
|---|---|
| Workspaces | Company, Nextrad and Literad |
| Contracting entities | Literad and Nextrad |
| `legacyContractingEntities` | Turns the single values records held before ADR-0025, `both` among them, into lists |
| Record types | Every core type, with layouts in `apps/literad/src/server/layouts.ts` |
| Outside systems | Kelpie only |
| Tables, routes, tools, screens and panels of its own | None |

## Screens and panels go in `apps/literad/src/web/`

Tailwind scans that folder and no other here. A component elsewhere loses its classes, with no error.

The guides name other folders with `@source` in a stylesheet that imports `@velvet-tiger/lumen-web/styles.css`. That does not work here. Tailwind resolves that `@import` without the `lumen-source` condition, so it looks for a build of the package. That is why `apps/literad/src/web/main.tsx` imports the stylesheet itself.

## Dependencies

Add `zod` or `drizzle-orm` to `apps/literad/package.json` when this app first imports it, at the version `packages/server/package.json` names. Two copies do not work together. `drizzle-kit` is already there.

## Tests

- Tests under `apps/literad/src/server/` run in the `instance` Vitest project, against this app's real files.
- `apps/literad/src/web/brand.test.ts` runs `parseBrand` on the brand, so a bad colour fails `make test`.
- `apps/literad/src/server/db/migrations.test.ts` applies this app's migrations to a new database.
- `packages/server/src/instance/coreImports.test.ts` checks that this app imports the packages only through their public entries.
- Core's own tests run against a neutral fixture, so they pass whatever this app holds.
