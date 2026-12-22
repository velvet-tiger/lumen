---
title: Customise workspaces, tags, entities, record types and tables
description: How to change the seeded workspaces, the starter tags, the contracting entities, the record types and their layouts, and the instance's own tables of a Lumen instance.
status: active
updated: 2026-12-22
type: Guide
---

# Customise workspaces, tags, entities, record types and tables

These choices are in `apps/literad/src/server/`, and each change is made there. `instance.ts` gathers them, and the entry files beside it pass them to core.

## Where each value lives

| What | File | Field |
|---|---|---|
| The workspaces `make seed` creates | `apps/literad/src/server/settings.ts` | `seedWorkspaces` (slug and name) |
| The tags `make seed` creates in each seeded workspace | `apps/literad/src/server/settings.ts` | `starterTags` |
| The contracting entities `make seed` creates | `apps/literad/src/server/settings.ts` | `starterContractingEntities` (key and name) |
| The keys each old contracting entity value becomes when `make seed` converts records | `apps/literad/src/server/settings.ts` | `legacyContractingEntities` |
| The record types the server registers, in order | `apps/literad/src/server/recordTypes.ts` | `instanceRecordTypes` |
| The rail: its sections and groups in order, and the landing section | `apps/literad/src/server/sections.ts` | `instanceSections` (`sections` and `landingSection`) |
| Where the instance's own migrations are | `apps/literad/src/server/instance.ts` | `migrationsFolder` (an absolute path, or left out) |

The files hold plain values. Core checks them all with `checkServerInstance` when the server, the worker or any command starts.

## The rules the check applies

- A workspace slug is lower-case letters, digits and single hyphens. No slug appears twice.
- There is no person directory. A Person lives in any workspace, and an owner is a Person in the record's own workspace (ADR-0031). An old `personDirectorySlug` setting is refused as an unknown setting: delete it.
- A starter tag follows the tag rule in the app: at most 80 characters, no hidden characters, and spaces normalised. No two starter tags differ only in letter case or spacing.
- A slug is at most 100 characters.
- A starter contracting entity's key is lower-case letters, digits and single underscores, at most 100 characters. No key appears twice, and no two names differ only in letter case. Records store the key, so it never changes.
- Every key in `legacyContractingEntities` is a starter key, and no old value lists a key twice.
- A seeded workspace name is a visible name: at most 100 characters, with at least one visible character, and no control, zero-width or text-direction characters. Runs of spaces become one, and the ends are trimmed.
- No setting is missing, and no unknown setting is present, at any level.
- The Person type is registered.
- `migrationsFolder` is left out, for an instance with no tables of its own, or is an absolute path to a folder with a readable `meta/_journal.json`. `lumen db-generate-instance` is the one command that accepts a folder that does not exist yet, and it creates the folder and the journal. A folder that holds `.sql` files and no journal is always refused.

The check applies these rules to `instanceSections`:

- A section's slug is a workspace slug of at most 100 characters. It is not `new`, which is reserved. No slug appears twice, whether it names a section or a group.
- A section's label is a visible name of at most 40 characters.
- A section's icon is one of `book-open`, `boxes`, `folder-kanban`, `server`, `users`, `activity`, `search`, `settings`, `scale`, `list-checks`, `shield-check`, `file-check` or `file-text`.
- A section's `shows` is `records` with a `recordType`, `search`, `settings` or `activity`. An `activity` section shows the workspace's activity feed: its record changes, newest first. It is optional, and has no other rule.
- A `records` section names a record type the instance registers. No type appears in two sections.
- Exactly one section shows `settings`, where members and invitations are managed. At most one shows `search`.
- A group has a slug of at most 100 characters and a label that is a visible name of at most 40 characters. It has no icon.
- A group holds one or more `records` sections. It holds no `search`, `settings` or `activity` section, and no other group.
- `landingSection` is the slug of one of the sections, not of a group.

A bad value stops the server, the worker and every command before they open the database. The message names each part of the instance that is wrong and its bad fields. For the record types it names the first problem of each bad type.

## Change a value

1. Open `apps/literad/src/server/settings.ts`.
2. Change the values in `instanceSettings`.
3. Run `make seed` to create any new workspace, starter tag or starter contracting entity. It changes no workspace, tag or contracting entity that already exists. It does rewrite any Vendor or policy Page that still holds one contracting entity value from before ADR-0025: each becomes a list of keys through `legacyContractingEntities`, with a new revision by the operator. It stops, converting nothing, if a record holds a value the map does not name, or the map names a key with no entry.

`make seed` never renames or removes a workspace, a tag or a contracting entity. Rename one in the app, on `/admin` or in the workspace's Settings. A platform admin adds, renames, archives and restores contracting entities on `/admin` (ADR-0025), so a new company needs no change here.

## Change the record types

1. Open `apps/literad/src/server/recordTypes.ts`.
2. Add or remove a type in `instanceRecordTypes`. Import the core types from `@velvet-tiger/lumen-server`. Put an instance's own type in `apps/literad/src/server/` too.
3. Keep the Person type. Owners are always Persons, and core refuses to start without it.

The registry checks every definition when the server starts (ADR-0006). A new type needs no migration.

### Write a record type

A type is a `RecordTypeDefinition`. Its `fields` are a Zod object, so import `z` from `zod`, and add `zod` to `dependencies` in `apps/literad/package.json` at the version `packages/server/package.json` names. Import the rest from `@velvet-tiger/lumen-server`:

| Export | Use it for |
|---|---|
| `RecordTypeDefinition` | The type itself |
| `RecordLinkDefinition` | A link in `links` |
| `RecordExternalRefDefinition`, `KELPIE_PROVIDER_NAME` | An outside item in `externalRefs`, and Kelpie's provider name |
| `RecordLayout` | The `layout` |
| `RecordUnderCheck`, `RecordIssue` | What a `checkRecord` rule takes and returns |
| `visibleText(schema)`, `multilineText(schema)` | A one-line or multiline text field with no hidden characters |
| `MULTILINE` | Showing a text field as several lines: `.meta({ title, ...MULTILINE })` |
| `PERSON_PICKER` | A top-level text field that holds a Person's id: `.meta({ title, ...PERSON_PICKER })` |
| `storableDateSchema` | A date field |
| `webAddressSchema(maxCharacters)` | A web address with no sign-in details |
| `contractingEntityKeyField(meta)`, `contractingEntityKeysSchema(meta)` | One contracting entity, or a list of them |
| `fieldSort(key)` | A `defaultSort` on one of the `sortableDateFields` |

`packages/server/src/instance/ownRecordType.test.ts` defines a type that uses every one of these.

## Lay out a record type's page and form

A type may declare where each item of its record page and its create and edit form goes ([ADR-0029](../adr/0029-type-declared-layouts-for-the-record-page-and-form.md)). A type with no layout shows every item in one column, in the default order.

1. Open `apps/literad/src/server/layouts.ts`. Add a `RecordLayout` for the type, or change one.
2. Give it one or more sections. Each section has an optional `heading`, one to three `columns` of item ids, and optional `widths`, one share from 1 to 4 per column.
3. Place every item the type has exactly once: `status`, `owner`, `tags`, `reviewBy`, `updated`, `body`, `links`, `attachments`, `history`, `classification` when the type has one, `externalRefs` when it declares an external reference, `ownedRecords` for the Person type, and `field:<key>` for each top-level field.
4. Optionally set `formActions: 'column'` to put the form's "About this change" and its Save and Cancel buttons at the foot of the last column, beside the body. Left out, they sit under the whole layout.
5. Attach the layout to its type in `apps/literad/src/server/recordTypes.ts`, as `layout`.

The registry refuses a layout that leaves out an item, places one twice or names one the type does not have, so the server will not start. When you add a field to a type that has a layout, place the field in the layout too.

```ts
export const SYSTEM_LAYOUT: RecordLayout = {
  sections: [
    {
      heading: 'About',
      columns: [
        ['field:purpose', 'body'],
        ['status', 'owner', 'tags', 'reviewBy', 'classification', 'updated'],
      ],
      widths: [2, 1],
    },
    { columns: [['links', 'attachments', 'history']] },
  ],
}
```

The example shows the shape only. Its field keys are not a real type's.

## Change the rail

1. Open `apps/literad/src/server/sections.ts` and change `instanceSections`. Keep the entries in rail order.
2. Restart the server. The web reads the rail from `GET /v1/sections` after sign-in, so it needs no change of its own. A browser tab that was already open keeps the old rail until the page is reloaded.

To group sections, give an entry a `slug`, a `label` and a `sections` list of `records` sections, in place of `icon` and `shows`. The top menu shows the group as one item that opens its first section, and the sidebar lists its sections while one of them is open. The phone drawer shows the group as one item that opens to show its sections. Each section keeps its own slug, so its URL does not change.

Every records section, the one that lists Persons included, shows each workspace's own records (ADR-0031). The section that lists Pages opens on the handbook tree. The search box in the top bar links to the section whose `shows.kind` is `search`, and is hidden when there is none. The search section has no menu link of its own. The settings section sits at the foot of the sidebar. Every other top-level entry is an item of the top menu.

A new icon name needs a core change in three places: `SECTION_ICON_NAMES` in `packages/server/src/instance/sections.ts`, `SECTION_ICON_NAMES` in `packages/web/src/api/sectionsApi.ts`, and its Lucide icon in `packages/web/src/shell/sectionIcons.ts`. The web refuses a rail that names an icon it cannot draw.

## Add a table of the instance's own

Instances add record types, not tables. A new type needs no migration, because one `record` table holds every type (ADR-0006). Add a table only when the instance truly needs one that a record type cannot hold.

1. Write the table in `apps/literad/src/server/db/schema.ts` with Drizzle's `pgTable`. Add `drizzle-orm` to `dependencies` in `apps/literad/package.json`, at the version `packages/server/package.json` names. Start its name with your instance's name, such as `acme_contract`. A later core release could add a table with an unprefixed name, and the two would clash.
2. To reference a core table, import it from `@velvet-tiger/lumen-server/schema`. It exports `workspace`, `record` and `user`. `record` is unique on its id and workspace id together, so a foreign key on both keeps a row in its record's workspace. Never re-export a core table from this file. drizzle-kit generates every table the file exports, so a re-exported core table would be created twice.
3. If the table holds rows that belong to a workspace, give it a `workspace_id` column that references `workspace`. Core has no public way to read or write such a table yet. The scoped data-access helpers are core's own until the extension point for MCP tools and REST routes gives them to an instance's services (VEL-762). Until then, do not query it from instance code: nothing would keep one workspace's rows from another.
4. Run `make db-generate-instance`. It runs `lumen db-generate-instance`, which reads the schema's path from `lumen.schema` in `apps/literad/package.json` and needs `drizzle-kit` in `devDependencies`. Node must be able to load the schema file, so write it in erasable TypeScript, with `.ts` in its import paths. The command writes a numbered SQL file and a snapshot into `apps/literad/src/server/db/migrations/`. It never touches core's folder, `packages/server/src/db/migrations/`. The first time, it also creates the folder and its journal, if `migrationsFolder` names one that does not exist. For SQL a schema cannot hold, such as a trigger, run `npm run db:generate:instance -- --custom --name add_guard`. It writes an empty migration to fill in. The command takes no other argument.
5. Read the SQL file. Check it creates or changes only your tables. Instance migrations run as the application role, and nothing stops them changing core. They must never alter or drop a core table, column, constraint or trigger. Core's guards depend on them: the append-only audit log, the revisions that cannot change, and the trigger that keeps a workspace owner.
6. Run `make migrate`.
7. Run `make reset`, then `make test`. `make reset` deletes the local database and migrates a new one. On a new database every instance migration runs after every core migration, so each one must still apply against the newest core schema. A migration written against an older core can pass on your upgraded database and fail on a new one. `apps/literad/src/server/db/migrations.test.ts` also applies your folder to a new database.

`make migrate` applies core's migrations first, then the instance's, then the job queue's schema. It skips the instance's step when the instance has no `migrationsFolder`. Core runs first so an instance table can reference a core table.

The instance's migrations are recorded in their own table, `drizzle.__drizzle_instance_migrations`. Core's stay in `drizzle.__drizzle_migrations`. Drizzle reads only the newest migration in its table and applies every migration newer than it. If both folders shared one table, an instance migration made after a core one would make that core migration look applied. It would then be skipped without an error.

`make migrate` also refuses a folder that holds a migration older than the newest one the database has applied from it, when that older one was never applied. This happens when a migration from another branch is merged with an older timestamp. The error names the folder and the migrations. Regenerate them so they come after the applied ones, then migrate again. It does not detect a migration that was edited after it was applied.

An instance table that references a core table depends on that table's shape. A core release that changes it may need an instance migration too. Read the release's upgrade notes before you upgrade (the release process is VEL-591).

## What is not yet configurable

Nothing is listed here at present. The Person messages no longer name a workspace (ADR-0031).

## Check the change

Run these from the repository root. Each must exit with 0:

```bash
make typecheck
make lint
make test
```

`make test` starts Postgres, so Docker must be running.

### Test the instance

Tests in `apps/literad/src/` import core only through the public entries.

- `checkServerInstance(instance)` from `@velvet-tiger/lumen-server` runs the start-up check. Its answer holds the registered types: `checkServerInstance(instance).recordTypes.find('vendor')`.
- `parseBrand(brand)` from `@velvet-tiger/lumen-web` runs the check the page makes when it loads.
- `migrateScratchDatabase(instance)` from `@velvet-tiger/lumen-server/testing` applies core's migrations and then the instance's to a new database, and removes it. It answers with the migrations `declared` and `applied`.

The tests under `apps/literad/src/server/` run in the `instance` Vitest project, against your files. Core tests run against the neutral fixture in `packages/server/src/testing/fixtureInstance/`, so they pass whatever your instance holds.
