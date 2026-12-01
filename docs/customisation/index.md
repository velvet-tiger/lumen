---
title: Customisation
description: How an instance changes what Lumen shows, without editing core code. Start here.
status: active
updated: 2026-12-02
type: Index
---

# Customisation

A Lumen instance keeps its own choices in `src/instance/`. Core code reads those choices from there and never names a brand. The design is in [ADR-0020](../adr/0020-lumen-as-a-starter-with-an-instance-folder.md).

An adopter changes `src/instance/` and their own docs. An adopter does not change core files. Core files then merge cleanly from upstream.

## Guides

| I want to change | Guide | State |
|---|---|---|
| The product name, the mark and the main colours | [`brand.md`](brand.md) | Built (VEL-587) |

## Not yet in `src/instance/`

These choices still sit in core files. Changing them in core makes every upstream merge harder. Move them only after the issue named here lands.

| Choice | Current location | Moves under |
|---|---|---|
| Record types | `src/server/records/registry.ts` (`RECORD_TYPES`) | VEL-585 |
| Workspace that holds every Person | `src/server/records/personType.ts` (`PERSON_DIRECTORY_SLUG`), and `src/web/records/recordSections.ts` | VEL-585 |
| Seeded workspaces | `src/server/db/seedWorkspaces.ts` (`SEED_WORKSPACES`) | VEL-585 |
| Starter tags | `src/server/db/seedTags.ts` (`STARTER_TAGS`) | VEL-585 |
| Contracting entities | `src/server/records/vendorType.ts` (`CONTRACTING_ENTITIES`) | VEL-585 |
| Error message that names the workspaces | `src/server/services/workspaces.ts` | VEL-585 |
| Rail sections and their order | `src/web/shell/sections.ts`, and `src/web/records/recordSections.ts` | VEL-586 |

VEL-584 defines the whole contract. Only its brand slice is built, in [`brand.md`](brand.md).

## Rules for changing an instance

1. Change files in `src/instance/` and your own docs. Do not change core files to set a choice that has a guide here.
2. Keep every value typed. The app checks the brand when it loads. A wrong value stops the app and names the file and the field.
3. Run the checks in [`brand.md`](brand.md#check-the-change) after each change.
4. Record your own choices in your own instance docs.

## Keeping this section true

When a choice moves into `src/instance/`, add a guide, add its row to the first table, and remove it from the second. Update [`../plans/state-tracker.md`](../plans/state-tracker.md) in the same change.
