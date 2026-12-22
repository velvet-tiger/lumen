# @velvet-tiger/lumen-server

The server half of Lumen, a context layer that people and agents share. It holds the REST API, the MCP endpoint, the job worker, the database migrations and the `lumen` command. `@velvet-tiger/lumen-web` is the UI.

> **For testing only.** Do not run a real service on this version. You cannot yet tell Lumen which proxy header holds a client's IP address. A client can choose its own sign-in rate limit. Behind a proxy that appends to `X-Forwarded-For`, one client can lock everyone out of sign-in.

## What you need

- Node 24 or later
- PostgreSQL 18, with an empty database. Lumen does not create the database
- An S3-compatible object store, with a private bucket. Lumen does not create the bucket
- A Google Cloud project, for sign-in

## Set up an app

These steps go from an empty folder to a signed-in page.

### 1. Pack the packages

The packages are not on npm yet. Pack them from a clone of Lumen's repository, into your app's folder:

```bash
npm ci
npm run build
npm pack --workspace packages/server --workspace packages/web --workspace packages/better-auth-oauth-provider --pack-destination /path/to/your-app
```

The third package is Lumen's fork of Better Auth's OAuth provider. Its README says what differs.

### 2. Start the app

Work in your app's folder from here. `"type": "module"` is required. `lumen.instance` says where your instance is. Create `package.json`:

```json
{
  "name": "acme-notes",
  "private": true,
  "type": "module",
  "lumen": {
    "instance": "./src/server/instance.ts"
  }
}
```

Keep your secrets out of Git. Create `.gitignore`:

```gitignore
node_modules/
dist/
.env
.env.local
```

Install the server and the fork together:

```bash
npm install --save-exact ./velvet-tiger-lumen-server-0.0.0.tgz @better-auth/oauth-provider@file:./velvet-tiger-better-auth-oauth-provider-1.7.2801.tgz better-auth@1.7.28 @better-auth/core@1.7.28
npm install --save-dev typescript @types/node
```

The last three names are for the tarball stage only. The server names the fork as an npm alias for `@better-auth/oauth-provider`, but the fork is not on npm yet, so your app names its tarball. Once your app does that, npm gives the fork the newest `better-auth` unless your app names the server's version too. When the packages are on npm, install the server alone. Do not use `--strict-peer-deps` here: npm then looks for the fork on npm and fails.

Your app must have one copy each of `better-auth`, `@better-auth/core` and `@better-auth/oauth-provider`. A second copy can appear when your app, or another package, asks for another version. Then the server, the worker and `lumen member` refuse to start, and name both copies and the line that fixes it.

Node runs your server files directly. So write them in erasable TypeScript: no enums, namespaces or parameter properties. Name the file in every relative import, such as `./instance.ts`. `skipLibCheck` is needed because Drizzle's own types name database drivers you do not have. Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "es2023",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true
  },
  "include": ["src/server"]
}
```

### 3. Write the instance

It holds your workspaces, record types and menu. Create `src/server/instance.ts`:

```ts
import { PERSON_TYPE, VENDOR_TYPE } from '@velvet-tiger/lumen-server'
import type { ServerInstance } from '@velvet-tiger/lumen-server'

export const instance: ServerInstance = {
  settings: {
    seedWorkspaces: [{ slug: 'head-office', name: 'Head office' }],
    starterTags: ['Facilities'],
    starterContractingEntities: [{ key: 'acme', name: 'Acme' }],
    legacyContractingEntities: {},
  },
  recordTypes: [PERSON_TYPE, VENDOR_TYPE],
  sections: {
    sections: [
      { slug: 'people', label: 'People', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      { slug: 'vendors', label: 'Vendors', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
      { slug: 'settings', label: 'Settings', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'vendors',
  },
}
```

### 4. Write the server and the worker

`webDirectory` is where your Vite build puts the UI. Every file in it is public. Create `src/server/server.ts`:

```ts
import { fileURLToPath } from 'node:url'
import { startLumenServer } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

await startLumenServer({ instance, webDirectory: fileURLToPath(new URL('../../dist/web', import.meta.url)) })
```

The worker runs the background jobs. Create `src/server/worker.ts`:

```ts
import { startLumenWorker } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

await startLumenWorker({ instance })
```

### 5. Build the UI

Follow the README of `@velvet-tiger/lumen-web`. It ends with a build in `dist/web`. Without one, the server answers the API and has no page.

### 6. Create the Google client

In the Google Cloud console, create an OAuth client of the type **Web application**. Add this authorised redirect URI, with your own `BETTER_AUTH_URL` in front:

```text
http://localhost:3000/v1/auth/callback/google
```

`BETTER_AUTH_URL` is the address the browser opens. In these steps the server serves the built UI, so it is `http://localhost:3000`. With the Vite dev server it is `http://localhost:5173`, and the client needs that redirect URI too.

### 7. Write the settings

Put these in `.env`, one `NAME=value` on each line. Never commit it. A missing or wrong setting stops the server and is named.

| Setting | Holds |
|---|---|
| `DATABASE_URL` | The `postgres://` address of a database that exists |
| `PORT` | The server's port: `3000` in these steps |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error` |
| `BETTER_AUTH_URL` | The address the browser opens: `http://localhost:3000` in these steps |
| `BETTER_AUTH_SECRET` | A random secret of at least 32 characters: `openssl rand -base64 32` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google OAuth client |
| `AUTH_ALLOWED_DOMAINS` | The Google Workspace domains that may sign in, separated by commas |
| `SECRET_ENCRYPTION_KEY` | 32 random bytes in base64: `openssl rand -base64 32` |
| `S3_ENDPOINT`, `S3_REGION` | The object store. The endpoint is `https`, unless it is on `localhost` |
| `S3_BUCKET` | A bucket that exists. It must be private, with no public read. Lumen checks permissions itself, and cannot check the bucket |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | A key with access to that bucket only |
| `S3_FORCE_PATH_STYLE` | `true` or `false`. Most stores you run yourself need `true` |

### 8. Migrate, seed and start

Use an address in one of your allowed domains.

```bash
npx --no-install lumen migrate
npx --no-install lumen seed
npx --no-install lumen bootstrap you@your-domain
node --env-file=.env --env-file-if-exists=.env.local src/server/server.ts
```

Keep `--no-install`. Without it, in a folder where this package is missing, `npx` can download and run an unrelated npm package that is also called `lumen`.

The commands and the server must read the same files, or they can use different databases. `lumen` reads `.env.local` and `.env`, and `.env.local` wins. The `node` command above does the same.

Run the worker in a second terminal:

```bash
node --env-file=.env --env-file-if-exists=.env.local src/server/worker.ts
```

### 9. Sign in

1. Open `http://localhost:3000` and sign in with the address you gave `bootstrap`. You are now a platform admin, but you are in no workspace yet.
2. Give yourself a role in the workspace that `seed` created. Use `/admin`, or run this:

   ```bash
   npx --no-install lumen member you@your-domain head-office owner
   ```

3. Load the page again. It opens on Vendors.

## Add a table

Most apps add record types and need no table. Skip this section until you need one.

1. Install Drizzle's generator, and `drizzle-orm` at the version Lumen uses. Two copies do not work together.

   ```bash
   npm install drizzle-orm@0.45.4
   npm install --save-dev drizzle-kit
   ```

   `drizzle-kit` brings an old `esbuild` that `npm audit` reports. This in your `package.json` replaces it:

   ```json
   "overrides": { "@esbuild-kit/esm-loader": "npm:tsx@^4.21.0" }
   ```

2. Name your schema beside `instance`, in the `lumen` part of `package.json`. A schema needs a migrations folder, so do the next step too.

   ```json
   "schema": "./src/server/db/schema.ts"
   ```

3. Add your migrations folder to the `instance` object, and import `fileURLToPath` from `node:url`. You do not create the folder. The first `db-generate-instance` does.

   ```ts
   migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),
   ```

4. Write the table. Start its name with your app's name, so a later Lumen table cannot clash with it. Create `src/server/db/schema.ts`:

   ```ts
   import { workspace } from '@velvet-tiger/lumen-server/schema'
   import { pgTable, text, unique } from 'drizzle-orm/pg-core'

   export const acmeRota = pgTable(
     'acme_rota',
     {
       id: text().primaryKey(),
       workspaceId: text().notNull().references(() => workspace.id),
       title: text().notNull(),
     },
     (table) => [unique('acme_rota_title_unique').on(table.workspaceId, table.title)],
   )
   ```

   Put `workspaceId` in every unique constraint. Without it, one workspace learns that another holds a value.

5. Generate the migration, read its SQL, then apply it. Commit the migrations folder.

   ```bash
   npx --no-install lumen db-generate-instance --name add_rota
   npx --no-install lumen migrate
   ```

Once the instance names a migrations folder, the server, the worker and every other command refuse to start without its journal.

## Add a route and a tool

An **extension** gives your table a REST API and MCP tools. You declare operations. Each one has a route and may have a tool, and Lumen builds both. Lumen checks who is calling and their role, reads and writes only the workspace in the address, and writes the audit entry.

1. Install `zod` at the version Lumen uses. Two copies do not work together.

   ```bash
   npm install zod@4.6.7
   ```

2. Write the extension. Create `src/server/rotaExtension.ts`:

   ```ts
   import { randomUUID } from 'node:crypto'
   import { defineExtension, defineOperation, visibleText } from '@velvet-tiger/lumen-server'
   import type { ExtensionContext, ExtensionOutcome, ExtensionRow, ExtensionWriteContext } from '@velvet-tiger/lumen-server'
   import { eq } from 'drizzle-orm'
   import { z } from 'zod'
   import { acmeRota } from './db/schema.ts'

   type Rota = ExtensionRow<typeof acmeRota>

   function oneRota([rota]: readonly Rota[]): ExtensionOutcome<Rota> {
     return rota === undefined ? { kind: 'refused', refusal: 'not_found' } : { kind: 'ok', value: rota }
   }

   const services = {
     // A select gives at most 100 rows unless it sets a limit, so say how many there are.
     list: async ({ data }: ExtensionContext, { offset }: { readonly offset: number }) => ({
       kind: 'ok' as const,
       value: { rotas: await data.select(acmeRota, { orderBy: acmeRota.title, offset }), total: await data.count(acmeRota) },
     }),

     get: async ({ data }: ExtensionContext, { id }: { readonly id: string }) => oneRota(await data.select(acmeRota, { where: eq(acmeRota.id, id) })),

     add: ({ data }: ExtensionWriteContext, { title }: { readonly title: string }) =>
       data.write(
         { action: 'rota_added', targetId: (rota: Rota) => rota.id, constraints: { acme_rota_title_unique: 'title_taken' } },
         async (tx) => oneRota(await tx.insert(acmeRota, { id: randomUUID(), title })),
       ),

     rename: ({ data }: ExtensionWriteContext, { id, title }: { readonly id: string; readonly title: string }) =>
       data.write({ action: 'rota_renamed', targetId: id, constraints: { acme_rota_title_unique: 'title_taken' } }, async (tx) =>
         oneRota(await tx.update(acmeRota, { title }, eq(acmeRota.id, id))),
       ),
   }

   const id = z.string().min(1).max(200)
   const title = visibleText(z.string().trim().min(1).max(100))

   export const rotaExtension = defineExtension({
     namespace: 'rota',
     tables: [acmeRota],
     createServices: () => services,
     operations: ({ list, get, add, rename }) => [
       defineOperation({
         name: 'list',
         access: 'read',
         route: { method: 'GET', path: '/rotas' },
         input: { offset: z.number().int().min(0).default(0) },
         tool: { title: 'List rotas', description: 'Lists 100 of a workspace’s rotas by title, from offset, and how many there are.' },
         run: list,
       }),
       defineOperation({ name: 'get', access: 'read', route: { method: 'GET', path: '/rotas/:id' }, input: { id }, run: get }),
       defineOperation({
         name: 'add',
         access: 'write',
         route: { method: 'POST', path: '/rotas' },
         input: { title },
         refusals: { title_taken: 409 },
         tool: { title: 'Add a rota', description: 'Adds a rota to a workspace.' },
         run: add,
       }),
       defineOperation({
         name: 'rename',
         access: 'write',
         route: { method: 'PATCH', path: '/rotas/:id' },
         input: { id, title },
         refusals: { title_taken: 409 },
         run: rename,
       }),
     ],
   })
   ```

3. Import `rotaExtension` from `./rotaExtension.ts` in `src/server/instance.ts`, and add it to the `instance` object:

   ```ts
   extensions: [rotaExtension],
   ```

4. Start the server again. Make an API key at `/account/api-keys`, with the editor role, and put it in your shell in place of `your-key`:

   ```bash
   export LUMEN_API_KEY='your-key'
   ```

5. Call the routes:

   ```bash
   curl http://localhost:3000/v1/ext/rota/workspaces/head-office/rotas \
     -H "Authorization: Bearer $LUMEN_API_KEY" -H 'Content-Type: application/json' -d '{ "title": "Front desk" }'
   curl http://localhost:3000/v1/ext/rota/workspaces/head-office/rotas -H "Authorization: Bearer $LUMEN_API_KEY"
   ```

   The first answers with the new rota. Run it again and it answers 409, `{"error":"title_taken"}`. Put the rota's `id` at the end of the second address to read that one.

An MCP client of `/mcp` now has the tools `ext_rota_list` and `ext_rota_add`. Lumen adds `workspace_id` to both. It also adds `change_summary` and `sources` to `ext_rota_add`, and requires them.

### An operation's fields

| Field | Holds |
|---|---|
| `name` | Snake case. The tool is `ext_<namespace>_<name>` |
| `access` | `read`, or `write`, which needs an editor or owner |
| `role` | `'owner'` narrows it to owners. An API key or a connected app is never an owner, so such an operation has no `tool` |
| `route` | The method and path, under `/v1/ext/<namespace>/workspaces/:slug`. `GET` goes with `read`, any other method with `write` |
| `input` | Zod fields. One named in the path, such as `:id`, must be text. A `GET` reads the rest from the query string, and any other method from a JSON body |
| `refusals` | Your own refusal codes, each with a status from 400 to 499 |
| `tool` | A title and description, for an MCP tool. Leave it out for a route only |
| `run` | Gets the context and the input. Answers `{ kind: 'ok', value }` or `{ kind: 'refused', refusal, issues }`. `issues` is optional: a list of `{ path, message }` |

Use `not_found`, `forbidden`, `invalid_input` and `conflict` without declaring them. A refusal from one of Lumen's own services goes through with its own code and status. TypeScript refuses any other code you did not declare, and at run time it answers 500.

### An operation's context

| Field | Holds |
|---|---|
| `workspace` | Its `id`, `slug` and `name`, and the caller's `role` |
| `accountId`, `surface` | The person it acts for, and `ui`, `api` or `mcp` |
| `caller` | Nothing you can read. Pass it to Lumen's services |
| `provenance` | The `summary` and `sources` a write was sent. The audit log does not keep them |
| `signal` | Aborts when nobody waits for the answer. Pass it to anything slow |
| `data` | `select`, `count` and, in a write, `write` |

- `select` gives at most 100 rows. Set `limit` for up to 1,000, and `offset` for the rest.
- `write` runs in one transaction with its audit entry. A refusal or an error undoes it. `constraints` names the unique and foreign key constraints that are refusals. Any other broken one answers 500.
- `insert` and `update` take values, never SQL. To count up, read the row with `tx.selectForUpdate`, then set the new value.
- Inside `write`, use only its `tx`. The rest of `data` and Lumen's services throw there.
- Await every call. An operation that answers before its calls finish fails, and the context stops working once it has answered.

To work with Lumen's records, take `core` in `createServices(core)` and keep it. Inside an operation, `core.records`, `core.links` and `core.search` take `context.caller` first and work in that operation's workspace: `core.records.get(caller, id)`.

### What you must check yourself

An extension is your own code in the server. Lumen can only keep workspaces apart in the statements it runs.

- Never open a database connection of your own. Use `data` for every read and write.
- Never put text from a request into `sql.raw`. `eq(table.column, value)` and a value in `` sql`…` `` are safe.
- A subquery in a `where` or an `orderBy` can read every workspace. Review each one.

## The `lumen` command

Run it in your app's folder, as `npx --no-install lumen <command>` or from a script in your `package.json`. It reads `lumen` in `package.json`, then `.env.local`, then `.env`. A variable already in the environment wins, then `.env.local`.

| Command | Does |
|---|---|
| `lumen migrate` | Applies Lumen's migrations, then yours, then the job queue's. Safe to run again |
| `lumen seed` | Creates the workspaces, tags and contracting entities in your settings, if missing. Safe to run again |
| `lumen bootstrap <email>` | Makes the first platform admin |
| `lumen invite <email>` | Invites an address to sign in |
| `lumen admin <email>` | Makes an existing account a platform admin |
| `lumen member <email> <workspace> <role> [--change-role]` | Gives an account a role: owner, editor or viewer |
| `lumen revoke <email>` | Takes access away and ends sessions |
| `lumen reinstate <email>` | Gives access back |
| `lumen db-generate-instance [--custom] [--name <name>]` | Generates a migration from your schema. `--custom` writes an empty one for your own SQL. Read the SQL before you apply it |

Run `lumen migrate` after every update of this package, before you start the server.

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-server` | The start functions, the built-in record types, and what your own type, routes and tools are made of |
| `@velvet-tiger/lumen-server/schema` | The tables your own table may reference |
| `@velvet-tiger/lumen-server/testing` | `migrateScratchDatabase(instance)`, for your tests. It needs `TEST_DATABASE_URL` |

If you import `zod` or `drizzle-orm`, install the version this package depends on. Two copies do not work together.

## Licence

MIT. See `LICENSE`.
