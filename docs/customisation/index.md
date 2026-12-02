---
title: Customisation
description: How an instance changes what Lumen shows, without editing core code. Start here.
status: active
updated: 2026-12-02
type: Index
---

# Customisation

A Lumen instance keeps its own choices in `src/instance/`. Core code reads those choices from there and never names a brand, a workspace, a contracting entity or a starter tag. The design is in [ADR-0020](../adr/0020-lumen-as-a-starter-with-an-instance-folder.md).

An adopter changes `src/instance/` and their own docs. An adopter does not change core files. Core files then merge cleanly from upstream.

## Guides

| I want to change | Guide | State |
|---|---|---|
| The product name, the mark and the main colours | [`brand.md`](brand.md) | Built (VEL-587) |
| The seeded workspaces, the workspace that holds every Person, the starter tags, the contracting entities, the record types and the rail | [`server.md`](server.md) | Built (VEL-584, VEL-585). The web keeps its own copies of the rail and the People home until VEL-586 |

## Not yet in `src/instance/`

These choices still sit in core files. Changing them in core makes every upstream merge harder. Move them only after the issue named here lands.

| Choice | Current location | Moves under |
|---|---|---|
| Workspace that holds every Person, as the web code finds People | `src/web/records/recordSections.ts` | VEL-586 |
| Rail sections and their order, as the web reads them | `src/web/shell/sections.ts`, and `src/web/records/recordSections.ts`. The server's copy is in `src/instance/server/sections.ts`. | VEL-586 |

VEL-584 defines the whole contract. Its brand slice is in [`brand.md`](brand.md), and its server slice in [`server.md`](server.md).

## Rules for changing an instance

1. Change files in `src/instance/` and your own docs. Do not change core files to set a choice that has a guide here. The one exception is the rail: until VEL-586, change its web copy too, as [`server.md`](server.md) describes.
2. Keep every value typed. The app checks the brand when it loads, and the server checks its settings when it starts. A wrong value stops it and names the file and the field.
3. Run the checks in the guide for what you changed after each change.
4. Record your own choices in your own instance docs.

## Keeping this section true

When a choice moves into `src/instance/`, add a guide, add its row to the first table, and remove it from the second. Update [`../plans/state-tracker.md`](../plans/state-tracker.md) in the same change.
