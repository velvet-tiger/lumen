---
title: Add screens and record panels
description: How to add pages of your own to the menu, and parts of your own to a record's page.
status: active
updated: 2026-12-23
type: Guide
---

# Add screens and record panels

A **screen** is a page of your own, shown by a section of the rail. The rail is the app's menu. A **panel** is a part of your own on a record's page. Both are React components your app passes to `mountLumen`. The design is in [ADR-0034](../adr/0034-instance-screens-and-record-panels.md), which is proposed.

The [web package's README](../../packages/web/README.md#add-a-screen) has a complete screen and a complete panel, what each is given, and what they may import. This page has the short steps, the rules and what a review must catch. Paths start from your app's folder.

## Where the files go

| What | Where |
|---|---|
| The components | A folder Tailwind scans: `src/web/`, or one your stylesheet names with [`@source`](brand.md#use-tailwind-classes), such as `src/screens/`. In any other, a component loses its classes, with no error |
| The keys they go under | `screens` and `panels`, in the call to `mountLumen` in `src/web/main.tsx` |
| The section that shows a screen | `sections` in your instance |
| The layout that places a panel | The `layout` of the record type |

## Add a screen

1. Write the component. Import from `@velvet-tiger/lumen-web` only.
2. Pass it to `mountLumen`, such as `screens: { rota: RotaScreen }`.
3. Add a section with `shows: { kind: 'screen', screen: 'rota' }`. It cannot go in a group.

## Add a panel

1. Write the component.
2. Pass it to `mountLumen`, such as `panels: { rota: RotaPanel }`.
3. Place `panel:rota` in the [layout](server.md#lay-out-a-record-types-page-and-form) of each type whose page shows it. A layout may place it once.

## The rules

- A key is lower-case letters, digits and single hyphens, at most 100 characters.
- A key the server names must have a component. If one has none, everyone sees a page at sign-in that names it. So release the server and the UI together.
- A component that no section or layout names is allowed. It never shows.
- Screens and panels call the same API as an agent, through `callLumen` or `useLumenRead`. If the data is not there, add an operation to an [extension](server.md#add-routes-and-tools-of-your-own). There are no endpoints for the UI alone.
- A panel does not show on the form.

## What code review must catch

A screen runs in the page with the person's session, and can do whatever they can.

- Text from a record in `dangerouslySetInnerHTML`.
- An address from a record in a link, with no check that it starts with `https://`.
- A direct `fetch`, in place of `callLumen`.
- A value put in a path without `encodeURIComponent`.
- A control hidden by `workspace.role` with no matching rule on the server.

## Check the change

Check the types, build the UI and start the server again:

```bash
npx --no-install tsc --project tsconfig.json
npx --no-install tsc --project tsconfig.web.json
npx --no-install vite build
```

Then sign in and look at the screen or the record. The first page after sign-in shows whether every key has a component.
