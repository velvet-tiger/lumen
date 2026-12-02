---
title: Customise workspaces, people, tags, entities and record types
description: How to change the seeded workspaces, the workspace that holds every Person, the starter tags, the contracting entities and the record types of a Lumen instance.
status: active
updated: 2026-12-02
type: Guide
---

# Customise workspaces, people, tags, entities and record types

The server reads these choices from `src/instance/server/`. Each change is made there, except the rail, which the web also reads. See [Change the rail](#change-the-rail).

## Where each value lives

| What | File | Field |
|---|---|---|
| The workspaces `make seed` creates | `src/instance/server/settings.ts` | `seedWorkspaces` (slug and name) |
| The workspace that holds every Person | `src/instance/server/settings.ts` | `personDirectorySlug` |
| The tags `make seed` creates in each seeded workspace | `src/instance/server/settings.ts` | `starterTags` |
| The legal entities on a Vendor contract and a policy Page | `src/instance/server/settings.ts` | `contractingEntities.values` |
| The help text on those two fields | `src/instance/server/settings.ts` | `contractingEntities.vendorFieldDescription` and `pageFieldDescription` |
| The record types the server registers, in order | `src/instance/server/recordTypes.ts` | `instanceRecordTypes` |
| The rail: its sections in order, and the landing section | `src/instance/server/sections.ts` | `instanceSections` (`sections` and `landingSection`) |

`settings.ts` also holds `parseServerInstanceSettings`, the check that runs when the server, `make seed` or `make member` loads it. Leave it as it is.

## The rules the check applies

- A workspace slug is lower-case letters, digits and single hyphens. No slug appears twice.
- `personDirectorySlug` must be one of the seeded slugs. The workspace name in messages and field help, such as "A current Person in the Company workspace", comes from that seeded workspace.
- A starter tag follows the tag rule in the app: at most 80 characters, no hidden characters, and spaces normalised. No two starter tags differ only in letter case or spacing.
- A slug is at most 100 characters.
- An entity value is lower-case letters, digits and single underscores. There is at least one, and none appears twice. The value is stored in records, so rename one only with a data change.
- A seeded workspace name is a visible name: at most 100 characters, with at least one visible character, and no control, zero-width or text-direction characters. Runs of spaces become one, and the ends are trimmed.
- No setting is missing, and no unknown setting is present, at any level.

The rail's check, `parseInstanceSections`, applies these rules to `instanceSections`:

- A section's slug is a workspace slug of at most 100 characters. It is not `new`, which is reserved. No slug appears twice.
- A section's label is a visible name of at most 40 characters.
- A section's icon is one of `book-open`, `boxes`, `folder-kanban`, `server`, `users`, `search` or `settings`.
- A section's `shows` is `records` with a `recordType`, `search` or `settings`.
- A `records` section names a record type the instance registers. No type appears in two sections.
- Exactly one section shows `settings`, where members and invitations are managed. At most one shows `search`.
- `landingSection` is the slug of one of the sections.

A bad setting stops the server, `make seed` and `make member` with the file and every bad field named. A bad rail stops the server when it starts, with the file and every bad field named.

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

## Change the rail

1. Open `src/instance/server/sections.ts` and change `instanceSections`. Keep the sections in rail order.
2. Restart the server. The web reads the rail from `GET /v1/sections` after sign-in, so it needs no change of its own. A browser tab that was already open keeps the old rail until the page is reloaded.

The section that lists Persons opens in the person directory from `settings.ts`. Every other section shows each workspace's own records. The section that lists Pages opens on the handbook tree. The search box in the rail links to the section whose `shows.kind` is `search`, and is hidden when there is none.

A new icon name needs a core change in three places: `SECTION_ICON_NAMES` in `src/server/instance/sections.ts`, `SECTION_ICON_NAMES` in `src/web/api/sectionsApi.ts`, and its Lucide icon in `src/web/shell/sectionIcons.ts`. The web refuses a rail that names an icon it cannot draw.

## What is not yet configurable

- The refusal code `person_outside_company`, and its message in `src/web/records/recordMessages.ts`, still name Company.
- The `invalid_owner` and `manager_invalid` messages in `src/web/records/recordMessages.ts` still say "Company".

## Check the change

Run these from the repository root. Each must exit with 0:

```bash
make typecheck
make lint
make test
```

`make test` starts Postgres, so Docker must be running.

`src/instance/server/settings.test.ts` shows how a test parses another instance's settings.

The tests under `src/instance/server/` run in the `instance` Vitest project, against your files. Core tests run against the neutral fixture in `src/server/testing/fixtureInstance/`, so they pass whatever your instance holds.
