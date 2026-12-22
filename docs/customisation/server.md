---
title: Customise workspaces, tags, entities, record types, tables, routes, tools and outside systems
description: How to change the seeded workspaces, the starter tags, the contracting entities, the record types and their layouts, the instance's own tables, REST routes and MCP tools, and the outside systems records point at.
status: active
updated: 2026-12-22
type: Guide
---

# Customise workspaces, tags, entities, record types, tables, routes, tools and outside systems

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
| The instance's own REST routes and MCP tools | `apps/literad/src/server/instance.ts` | `extensions` (a list, or left out) |
| The outside systems a record may point at | `apps/literad/src/server/instance.ts` | `externalRefProviders` (a list, or left out) |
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
- A section's `shows` is `records` with a `recordType`, `search`, `settings`, `activity`, or `screen` with the key of [a screen of the instance's own](web.md). An `activity` section shows the workspace's activity feed: its record changes, newest first. It is optional, and has no other rule.
- A `records` section names a record type the instance registers. No type appears in two sections.
- Exactly one section shows `settings`, where members and invitations are managed. At most one shows `search`. No screen appears in two sections.
- A group has a slug of at most 100 characters and a label that is a visible name of at most 40 characters. It has no icon.
- A group holds one or more `records` sections. It holds no `search`, `settings`, `activity` or `screen` section, and no other group.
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
| `RecordExternalRefDefinition`, `KELPIE_PROVIDER_NAME` | An outside item in `externalRefs`, and Kelpie's provider name. The instance must [list the provider](#point-at-items-in-another-system) |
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
3. Place every item the type has exactly once: `status`, `owner`, `tags`, `reviewBy`, `updated`, `body`, `links`, `attachments`, `history`, `classification` when the type has one, `externalRefs` when it declares an external reference, `ownedRecords` for the Person type, and `field:<key>` for each top-level field. You may also place [a panel of the instance's own](web.md#add-a-panel) once, as `panel:<key>`.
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
3. If the table holds rows that belong to a workspace, give it a `workspace_id` column that references `workspace`. Read and write it only through [an extension](#add-routes-and-tools-of-the-instances-own), whose helpers keep one workspace's rows from another. Put `workspace_id` in each unique constraint.
4. Run `make db-generate-instance`. It runs `lumen db-generate-instance`, which reads the schema's path from `lumen.schema` in `apps/literad/package.json` and needs `drizzle-kit` in `devDependencies`. Node must be able to load the schema file, so write it in erasable TypeScript, with `.ts` in its import paths. The command writes a numbered SQL file and a snapshot into `apps/literad/src/server/db/migrations/`. It never touches core's folder, `packages/server/src/db/migrations/`. The first time, it also creates the folder and its journal, if `migrationsFolder` names one that does not exist. For SQL a schema cannot hold, such as a trigger, run `npm run db:generate:instance -- --custom --name add_guard`. It writes an empty migration to fill in. The command takes no other argument.
5. Read the SQL file. Check it creates or changes only your tables. Instance migrations run as the application role, and nothing stops them changing core. They must never alter or drop a core table, column, constraint or trigger. Core's guards depend on them: the append-only audit log, the revisions that cannot change, and the trigger that keeps a workspace owner.
6. Run `make migrate`.
7. Run `make reset`, then `make test`. `make reset` deletes the local database and migrates a new one. On a new database every instance migration runs after every core migration, so each one must still apply against the newest core schema. A migration written against an older core can pass on your upgraded database and fail on a new one. `apps/literad/src/server/db/migrations.test.ts` also applies your folder to a new database.

`make migrate` applies core's migrations first, then the instance's, then the job queue's schema. It skips the instance's step when the instance has no `migrationsFolder`. Core runs first so an instance table can reference a core table.

The instance's migrations are recorded in their own table, `drizzle.__drizzle_instance_migrations`. Core's stay in `drizzle.__drizzle_migrations`. Drizzle reads only the newest migration in its table and applies every migration newer than it. If both folders shared one table, an instance migration made after a core one would make that core migration look applied. It would then be skipped without an error.

`make migrate` also refuses a folder that holds a migration older than the newest one the database has applied from it, when that older one was never applied. This happens when a migration from another branch is merged with an older timestamp. The error names the folder and the migrations. Regenerate them so they come after the applied ones, then migrate again. It does not detect a migration that was edited after it was applied.

An instance table that references a core table depends on that table's shape. A core release that changes it may need an instance migration too. Read the release's upgrade notes before you upgrade (the release process is VEL-591).

## Add routes and tools of the instance's own

An **extension** gives the instance its own REST routes and MCP tools. The design is in [ADR-0033](../adr/0033-instance-extensions-as-operations.md). The [server package's README](../../packages/server/README.md#add-a-route-and-a-tool) has a complete small one. Literad's instance has none.

You declare **operations**. Core builds each one's route, and its tool if it asks for one. So a tool always has a route, and both check and answer the same. An operation never sees the request, the MCP message or the database.

1. Write the table, if you need one, as above.
2. Write the extension with `defineExtension` and `defineOperation` from `@velvet-tiger/lumen-server`.
3. Add it to `extensions` in `apps/literad/src/server/instance.ts`.
4. Test it through the running app, for two workspaces and for a viewer.

### What an extension declares

| Field | Holds |
|---|---|
| `namespace` | 2 to 20 lower-case letters and digits, starting with a letter. It is in every route and tool name |
| `tables` | The instance's own tables it reads or writes. Each needs a NOT NULL `workspaceId` that references `workspace`, and no two columns with one name in the database |
| `createServices(core)` | Makes your services. Called once, when the instance is checked, so it runs for commands too. Keep `core` and call it only inside an operation |
| `operations(services)` | The list of operations |

### What an operation declares

| Field | Holds |
|---|---|
| `name` | Snake case. The tool is `ext_<namespace>_<name>`, at most 64 characters |
| `access` | `read`, or `write` for an editor or owner |
| `role` | `'owner'` narrows it to owners. An API key or a connected app is never an owner, so such an operation cannot have a `tool` |
| `route` | The method and path. It is served at `/v1/ext/<namespace>/workspaces/:slug<path>`. `GET` goes with `read`, and any other method with `write` |
| `input` | Zod fields, the same for the route and the tool. An input in the path, such as `:id`, must be text. Bound a number to what its column holds |
| `refusals` | Your own refusal codes, each with a 4xx status |
| `tool` | The tool's title and description. Leave it out for a route only |
| `run(context, input)` | Does the work, and answers `{ kind: 'ok', value }` or `{ kind: 'refused', refusal, issues }` |

A `GET` reads its input from the path and the query string. Numbers and booleans are converted, and a repeated parameter makes a list. So a `GET` takes no nested input. Any other method takes a JSON body of at most 64 KiB. Both refuse an input that is not declared. The answer is your `value` as JSON, with status 200.

Core's own refusals need no declaration, and you cannot declare one again:

- `not_found` (404), `forbidden` (403), `invalid_input` (400), `conflict` (409), `provenance_required` (422) and `cancelled` (408).
- Every code of core's record, link and search services, such as `email_taken` or `link_exists`. Each has the status core's own route gives it. They are in `packages/server/src/routes/refusalStatuses.ts`.

Any other code must be in `refusals`. TypeScript refuses one that is not, in the answer and in `constraints`. At run time it is a bug, and answers 500.

A value that passes your `input` and that Postgres cannot hold, such as 3,000,000,000 in an `integer` column, answers `invalid_input`. It cannot say which input was wrong, so bound each number in `input` too.

### What an operation gets

`context` holds:

- `caller`. Pass it to core's services. They accept no other, and there is nothing in it to read.
- `accountId`, the account the operation acts for. With an API key or a connected app, it is the person's who made it.
- `surface`: `ui`, `api` or `mcp`.
- `workspace`, with its `id`, `slug`, `name` and the caller's `role`.
- `data`, the only way to your tables.
- `provenance`, with `summary` and `sources`. A tool that writes must send both, as `change_summary` and `sources`. On a route they are optional, as `summary` and `sources` in the body. Pass them to core's record services, or keep them in your own table. The audit log does not hold them, because it takes no free text.
- `signal`, which aborts when the caller stops waiting. Pass it to anything slow.

`data.select(table, { where, orderBy, limit, offset })` and `data.count(table, where)` read. A select gives at most 100 rows unless you set `limit`, which can be up to 1,000.

`data.write(change, work)` runs `work` in one transaction. `work` gets `tx`, with `select`, `selectForUpdate`, `insert`, `update` and `delete`.

- `change.action` is a fixed name such as `shift_added`. `change.targetId` is the changed item's id, or a function that finds it in the result. They go in the audit entry, `extension.changed`. One write makes one entry. A write that changed nothing makes none.
- `change.constraints` turns a broken unique or foreign key constraint into a refusal: `{ acme_shift_day_unique: 'day_taken' }`. Any other database error is a 500.
- A refusal, an error or a cancelled request undoes the whole write.
- `insert` and `update` take values, never SQL. For arithmetic on a column, lock the row, then set the value:

  ```ts
  data.write({ action: 'shift_joined', targetId: id }, async (tx) => {
    const [shift] = await tx.selectForUpdate(acmeShift, { where: eq(acmeShift.id, id) })

    if (shift === undefined) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    await tx.update(acmeShift, { people: shift.people + 1 }, eq(acmeShift.id, id))

    return { kind: 'ok', value: { id } }
  })
  ```

`core` gives your services `records` (get, list, create, update, archive), `links` (listForRecord, create, remove), `search`, a `logger` and `now()`. They follow the same rules as core's own routes, in the operation's workspace only. A record of another workspace is `not_found`, even when the caller can reach it. The target of a new link may be in another workspace, as in core. An operation declared `read` cannot write through them. A record write and a `data.write` are two transactions. If the second fails, the first stays.

Return a service's refusal as it came. A change to a record can also answer `stale`, when someone saved it first. That is not a refusal, so map it. `conflict` is the usual answer:

```ts
const archived = await core.records.archive(caller, id, { expectedRevision })

switch (archived.kind) {
  case 'ok':
    return { kind: 'ok', value: { id: archived.value.id } }
  case 'stale':
    return { kind: 'refused', refusal: 'conflict' }
  case 'refused':
    return archived
}
```

### When the context works

Core stops an operation that breaks one of these, undoes a write that is still open, and answers 500. The log says which.

- **Only until the operation answers.** Never keep `context`, `data` or `caller` for a later call. They would act for the wrong person, so they throw.
- **Only `tx` inside `data.write`.** `data.select`, `data.count`, a second `data.write` and core's services all throw there. Each would take another database connection while the write holds one, and enough requests doing that would stop the server. Make those calls before or after the write.
- **Await every call.** An operation that answers while one is running fails, and that call's write is undone. Several reads may run at once. A `data.write` runs alone.
- **An error always counts.** A call that throws fails the operation, even inside a `try`. A refusal is an answer and does not throw.

### What core enforces

- Every route needs a session or an API key. A change made with a session needs Lumen's own origin. Rate limits count each request.
- Core finds the workspace before your code runs. One the caller cannot reach answers `not_found`.
- Core checks the role before your code runs, and again inside each write.
- Every statement `data` runs has a condition on this workspace beside your `where`. Core also checks each row a statement gives back, and throws when one is from another workspace, which undoes a write. `count` gives back a number and no rows, so nothing checks it.
- `insert` sets `workspaceId`, and neither `insert` nor `update` accepts one. Neither accepts SQL as a value.
- `data` takes only the tables you list.
- The server, the worker and every command refuse to start on a bad declaration, and name the extension and the operation.

### What only code review catches

An extension is your own code in the server's process. Core cannot stop these, so look for them in every review:

- **A database connection of its own.** An extension that imports `postgres`, or connects through `drizzle-orm`, bypasses every rule above: workspaces, roles and the audit log. Import only table columns and operators such as `eq` from `drizzle-orm`.
- **Text from a request in raw SQL.** Never put it in `sql.raw`. Text such as `true) or (true` closes the parentheses core adds. Core cannot refuse that without reading SQL as Postgres does. The check on the rows stops a `select`, an `update` and a `delete`. It cannot stop a `count`, or a subquery in the text. A value in `` sql`…` `` is sent as a parameter, and is safe.
- **A `where` or an `orderBy` that reads another table.** A subquery on `record`, or on another table, is not held to the workspace. Only the outer rows are.
- **A unique constraint without `workspaceId`.** It lets one workspace learn that another holds a value. Put `workspaceId` in every unique constraint.
- **A foreign key to `record` on the id alone.** It lets a row name another workspace's record. Use both `id` and `workspace_id`.
- **Text in a log line.** Log ids only.
- **Text as a `targetId`.** The audit log keeps it, and the audit page shows it. Give the item's id.
- **A repeated call.** `record_create` has an idempotency key, and an extension's writes do not. A unique constraint is the usual way to make a retry safe.

### What an extension cannot do yet

There are no operations across workspaces, background jobs, webhooks, file downloads or streamed answers. A screen or a panel over an extension is [a part of the web app](web.md).

## Point at items in another system

A record can hold an **external reference**: a pointer to an item in another system, with a small snapshot of it. A **provider** is the code that knows one system. The design is in [ADR-0026](../adr/0026-external-references-as-cached-snapshots-behind-providers.md). The [server package's README](../../packages/server/README.md#point-at-items-in-another-system) has a complete small provider.

An instance lists its providers in `externalRefProviders`. Core has one of its own, `KELPIE_PROVIDER`. An instance that lists none points at nothing. Literad's lists Kelpie only.

1. Write the provider with `defineExternalRefProvider`, or import `KELPIE_PROVIDER`. Both come from `@velvet-tiger/lumen-server`.
2. Add it to `externalRefProviders` in `apps/literad/src/server/instance.ts`.
3. Name it in the `externalRefs` of each type that may point at it. A type may name only a listed provider and one of its object types.
4. If the type has a layout, place `externalRefs` in it. When a type stops declaring any reference, take the item out again.
5. Restart the server. Reload each open browser tab.

### What a provider declares

| Field | Holds |
|---|---|
| `name` | 1 to 50 lower-case letters and underscores. It is stored with each reference, so never change it. `kelpie` is core's |
| `displayName` | What people and agents read, such as `Acme Desk` |
| `objectTypes` | The kinds of item: a `name`, a `displayName` and, if the provider lists the people at one, `contacts: true` |
| `searchable` | Whether it has a `search` |

### What a provider does

`create(core)` gives back the methods. It runs once, when the web service starts. The worker and the commands never call it.

| Method | Does |
|---|---|
| `parseAddress(input)` | Reads a pasted id or web address. Gives null for anything else. It must read every id that `search` gives, because a picked item is added by its id. It is not async |
| `fetch(request)` | Reads one item. Answers `found` with a snapshot, `not_found`, or `unavailable` with a `reason` code and a `message` for a person |
| `search(request)` | Finds at most `limit` items by part of their name. Leave it out when `searchable` is false |
| `contacts(request)` | Lists the people at an item, read live and never stored. Leave it out when no object type has `contacts` |

`fetch` and `contacts` get `expectedSource`, the `source` the snapshot was stored with. If your settings can point at another account of the same system, give each snapshot a `source`. Answer `unavailable` when it no longer matches. Otherwise an item can be marked gone because Lumen asked the wrong account.

### What core does with an answer

Core does not trust it. Every answer goes through `packages/server/src/externalRefs/guardedProvider.ts`:

- Text loses its control and hidden characters, and is cut to what the table holds.
- A web address must be `http` or `https`. A snapshot with any other is refused whole.
- A search result is left out when its id is not one `parseAddress` reads back. Core keeps at most `limit`.
- At most 100 results of one search are looked at, and the rest are dropped unread.
- At most 200 contacts are shown, each with at most 20 titles.
- A refresh whose snapshot has another `source` than the stored one is refused, with the reason `source_changed`. The stored snapshot stays.
- Each person may make 40 searches of one provider a minute in a workspace, and the workspace 120. Past either, a search is refused with the reason `rate_limited`, and your `search` is not called. Kelpie has the same limits.
- A throw, an answer in the wrong shape, or no answer in 10 seconds becomes `unavailable`, with core's own message. The record page still opens.
- The log names the provider, the method, the ids and the kind of error, such as `TypeError`. It leaves out an error's name and message, because your code or a library chose them and they can hold a query or an answer.

So core's log line will not tell you what the other system said. Log that yourself with `core.logger`, and log ids and codes only.

Core stops waiting after 10 seconds, but it cannot stop your request. Give each `fetch` call an `AbortSignal.timeout` of less than that.

### Settings and secrets

Pass your provider its settings yourself, as the README's example does. Read them inside `create`. The worker, the commands and the tests import the instance too, and a setting read on import would stop them. `core` holds a `logger` and `now()`, and no database, settings, cipher or job queue.

So a provider's token is one for the whole app. **A different token for each workspace cannot be stored.** A secret that Lumen must send again needs to be sealed, kept out of every answer and log, and removed when its workspace asks. Kelpie's key has that, in ADR-0024 and ADR-0028. Another needs its own ADR first. Never put a secret in a record.

One token for the app also means that every workspace shares what it can read:

- An editor or an owner in any workspace can search all of it by name, and add any item by its id.
- When the provider lists contacts, anyone who can read a record can read the contacts of the items it points at. That includes viewers.

Give the token the least access that works.

### Turn Kelpie on or off

Listing `KELPIE_PROVIDER` turns on Kelpie's routes, its webhook, its two background jobs, its panel in Settings and its part of a Person's page. The server and the worker then need `SECRET_ENCRYPTION_KEY`, 32 random bytes in base64. Without Kelpie the key may be left out. If it is set, it is still checked.

To turn Kelpie off:

1. Disconnect each workspace in its Settings, so Kelpie stops sending to Lumen. Once Kelpie is off, Lumen cannot tell Kelpie to stop.
2. Take `KELPIE_PROVIDER` out of the list, and Kelpie's references out of the record types.
3. Restart the server and the worker. The worker removes Kelpie's schedule from the job queue.

Kelpie's tables stay, and its audit entries can still be read.

A workspace that was not disconnected in step 1 also leaves its sealed key and webhook secret in the database. No screen shows them while Kelpie is off. The server logs a warning with their count when it starts. To delete them, turn Kelpie on again, disconnect each workspace, and turn it off.

### When a provider is no longer listed

The references it made stay on their records, with their last snapshot. They show on the record page, in lists, to agents and in the history. A person can remove one. Nobody can refresh it or add another. Put the provider back, and they work again.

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
