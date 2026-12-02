---
title: Customise workspaces, people, tags, entities and record types
description: How to change the seeded workspaces, the workspace that holds every Person, the starter tags, the contracting entities and the record types of a Lumen instance.
status: active
updated: 2026-12-02
type: Guide
---

# Customise workspaces, people, tags, entities and record types

The server reads these choices from `src/instance/server/`. Each change is made there only.

## Where each value lives

| What | File | Field |
|---|---|---|
| The workspaces `make seed` creates | `src/instance/server/settings.ts` | `seedWorkspaces` (slug and name) |
| The workspace that holds every Person | `src/instance/server/settings.ts` | `personDirectorySlug` |
| The tags `make seed` creates in each seeded workspace | `src/instance/server/settings.ts` | `starterTags` |
| The legal entities on a Vendor contract and a policy Page | `src/instance/server/settings.ts` | `contractingEntities.values` |
| The help text on those two fields | `src/instance/server/settings.ts` | `contractingEntities.vendorFieldDescription` and `pageFieldDescription` |
| The record types the server registers, in order | `src/instance/server/recordTypes.ts` | `instanceRecordTypes` |

`settings.ts` also holds `parseServerInstanceSettings`, the check that runs when the server, `make seed` or `make member` loads it. Leave it as it is.

## The rules the check applies

- A workspace slug is lower-case letters, digits and single hyphens. No slug appears twice.
- `personDirectorySlug` must be one of the seeded slugs. The workspace name in messages and field help, such as "A current Person in the Company workspace", comes from that seeded workspace.
- A starter tag follows the tag rule in the app: at most 80 characters, no hidden characters, and spaces normalised. No two starter tags differ only in letter case or spacing.
- A slug is at most 100 characters.
- An entity value is lower-case letters, digits and single underscores. There is at least one, and none appears twice. The value is stored in records, so rename one only with a data change.
- No setting is missing, and no unknown setting is present, at any level.

A bad value stops the server, `make seed` or `make member` with the file and every bad field named.

## Change a value

1. Open `src/instance/server/settings.ts`.
2. Change the values passed to `parseServerInstanceSettings` at the bottom of the file.
3. Run `make seed` to create any new workspace or starter tag. It changes nothing that already exists.

`make seed` never renames or removes a workspace or a tag. Rename one in the app, on `/admin` or in the workspace's Settings.

Changing `personDirectorySlug` on a database that already holds Persons moves no records. The old workspace's Persons stop counting as owners. Do it only on a new instance.

## Change the record types

1. Open `src/instance/server/recordTypes.ts`.
2. Add or remove a type in `instanceRecordTypes`. The core types are in `src/server/records/`. Put an instance's own type in `src/instance/server/` too.
3. Keep the Person type. Owners are always Persons.

The registry checks every definition when the server starts (ADR-0006). A new type needs no migration.

## What is not yet configurable

- The rail sections are defined in `src/instance/server/sections.ts`, and the server checks them when it starts. The web still reads its own copy, in `src/web/shell/sections.ts` and `src/web/records/recordSections.ts`, until VEL-586. Until then, change the rail in both places. `sections.test.ts` fails when they differ.
- The `'company'` slug the web code uses to find People is in `src/web/records/recordSections.ts` until VEL-586.
- The refusal code `person_outside_company`, and its message in `src/web/records/recordMessages.ts`, still name Company.
- Several core tests still assert Literad's values. VEL-588 moves them to a fixture instance.

## Check the change

Run these from the repository root. Each must exit with 0:

```bash
make typecheck
make lint
make test
```

`make test` starts Postgres, so Docker must be running.

`src/instance/server/settings.test.ts` shows how a test parses another instance's settings.
