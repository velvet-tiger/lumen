---
title: Add screens and record panels
description: How an instance adds pages of its own to the rail, and parts of its own to a record's page.
status: active
updated: 2026-12-22
type: Guide
---

# Add screens and record panels

A **screen** is a page of the instance's own, shown by a section of the rail. A **panel** is a part of its own on a record's page. Both are React components the app passes to `mountLumen`. The design is in [ADR-0034](../adr/0034-instance-screens-and-record-panels.md), which is proposed.

The [web package's README](../../packages/web/README.md#add-a-screen) has a complete screen and a complete panel, what each is given, and what they may import. This page has what is particular to `apps/literad/`. Literad has no screen or panel of its own at present.

## Where the files go

| What | File |
|---|---|
| The components | `apps/literad/src/web/`, and nowhere else |
| The keys they go under | `apps/literad/src/web/main.tsx`, in `screens` and `panels` |
| The section that shows a screen | `apps/literad/src/server/sections.ts` |
| The layout that places a panel | `apps/literad/src/server/layouts.ts` |

Tailwind scans `apps/literad/src/web/` only. A component in another folder loses its classes, with no error. The README's app keeps its screens in `src/screens/` and names that folder with `@source` in a stylesheet. That does not work here, for the reason in [`brand.md`](brand.md#use-tailwind-classes).

## Add a screen

1. Write the component in `apps/literad/src/web/`. Import from `@velvet-tiger/lumen-web` only, never from a path in `packages/`.
2. Pass it to `mountLumen` in `main.tsx`, such as `screens: { rota: RotaScreen }`.
3. Add a section with `shows: { kind: 'screen', screen: 'rota' }` to `sections.ts`. It cannot go in a group.

## Add a panel

1. Write the component in `apps/literad/src/web/`.
2. Pass it to `mountLumen` in `main.tsx`, such as `panels: { rota: RotaPanel }`.
3. Place `panel:rota` in the layout of each type whose page shows it, in `layouts.ts`. A layout may place it once.

## The rules

- A key is lower-case letters, digits and single hyphens, at most 100 characters.
- A key the server names must have a component. If one has none, everyone sees a page at sign-in that names it. So release the server and the UI together.
- A component that no section or layout names is allowed. It never shows.
- Screens and panels call the same API as an agent, through `callLumen` or `useLumenRead`. If the data is not there, add an operation to an [extension](server.md#add-routes-and-tools-of-the-instances-own). There are no endpoints for the UI alone.
- A panel does not show on the form.

## What code review must catch

A screen runs in the page with the person's session, and can do whatever they can.

- Text from a record in `dangerouslySetInnerHTML`.
- An address from a record in a link, with no check that it starts with `https://`.
- A direct `fetch`, in place of `callLumen`.
- A value put in a path without `encodeURIComponent`.
- A control hidden by `workspace.role` with no matching rule on the server.

## Check the change

Run these from the repository root. Each must exit with 0:

```bash
make typecheck
make lint
make test
make build
```

Then run `make dev`, open the address Vite prints and look at the screen or the record. The first page after sign-in shows whether every key has a component.
