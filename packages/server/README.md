# @velvet-tiger/lumen-server

The server half of Lumen, a context layer that people and agents share. It holds the REST API, the MCP endpoint, the job worker, the database migrations and the `lumen` command. `@velvet-tiger/lumen-web` is the UI.

## What you need

- Node 24 or later
- PostgreSQL 18, with an empty database. Lumen does not create the database
- An S3-compatible object store, with a private bucket. Lumen does not create the bucket
- A Google Cloud project, for sign-in

## Set up an app

These steps go from an empty folder to a signed-in page.

### 1. Start the app

Work in your app's folder. `"type": "module"` is required. `lumen.instance` says where your instance is. Create `package.json`:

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

Install the server:

```bash
npm install --save-exact @velvet-tiger/lumen-server
npm install --save-dev typescript @types/node
```

It brings `@velvet-tiger/better-auth-oauth-provider`, Lumen's fork of Better Auth's OAuth provider, under the name `@better-auth/oauth-provider`. The fork's README says what differs.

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

### 2. Write the instance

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

### 3. Write the server and the worker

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

### 4. Build the UI

Follow the README of `@velvet-tiger/lumen-web`. It ends with a build in `dist/web`. Without one, the server answers the API and has no page.

### 5. Create the Google client

In the Google Cloud console, create an OAuth client of the type **Web application**. Add this authorised redirect URI, with your own `BETTER_AUTH_URL` in front:

```text
http://localhost:3000/v1/auth/callback/google
```

`BETTER_AUTH_URL` is the address the browser opens. In these steps the server serves the built UI, so it is `http://localhost:3000`. With the Vite dev server it is `http://localhost:5173`, and the client needs that redirect URI too.

### 6. Write the settings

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
| `S3_ENDPOINT`, `S3_REGION` | The object store. The endpoint is `https`, unless it is on `localhost` |
| `S3_BUCKET` | A bucket that exists. It must be private, with no public read. Lumen checks permissions itself, and cannot check the bucket |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | A key with access to that bucket only |
| `S3_FORCE_PATH_STYLE` | `true` or `false`. Most stores you run yourself need `true` |

An app that turns on Kelpie needs one more setting. See [Kelpie](#kelpie).

An app behind a proxy needs one more too. See [Run behind a proxy](#run-behind-a-proxy). These steps use no proxy.

### 7. Migrate, seed and start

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

### 8. Sign in

1. Open `http://localhost:3000` and sign in with the address you gave `bootstrap`. You are now a platform admin, but you are in no workspace yet.
2. Give yourself a role in the workspace that `seed` created. Use `/admin`, or run this:

   ```bash
   npx --no-install lumen member you@your-domain head-office owner
   ```

3. Load the page again. It opens on Vendors.

## Run behind a proxy

Lumen limits sign-in attempts and new OAuth clients by IP address. It also records the address of each sign-in. With no proxy, it uses the address of the network connection and ignores any header a client sends.

The server speaks plain HTTP. So an app with an `https` address has a proxy in front, and the connection's address is the proxy's. Tell Lumen how to find the client's address. Both settings are optional, and an empty value counts as not set:

| Setting | Holds |
|---|---|
| `TRUSTED_PROXIES` | The IP addresses and CIDR ranges of your proxies, separated by commas, such as `10.0.0.5,192.0.2.0/24` |
| `CLIENT_IP_HEADER` | The header your proxy writes the client's address in. With `TRUSTED_PROXIES` set, it is `x-forwarded-for` unless you name another |

**Set `TRUSTED_PROXIES` if you know your proxies' addresses.** Lumen reads the header only on a connection from one of them. It reads the addresses from the right, skips your proxies, and takes the first other address. An address the client added on the left changes nothing. List every proxy in the chain. Keep each range as narrow as you can, because any machine inside it can claim any address. The server refuses a range that holds every address, such as `0.0.0.0/0` or `::/0`.

**Set only `CLIENT_IP_HEADER` if you do not know them.** Lumen then reads that header on every connection, and only when it holds one address. This is safe only when both are true:

- The proxy replaces the header, whatever the client sent.
- Your network lets nobody reach the server except through the proxy. Anyone who can reach it directly can claim any address.

Your host's documentation says which header its proxy writes, and whether it replaces or adds to it. Lumen does not read the `Forwarded` header.

With an `https` address and neither setting, the server starts and logs a warning. It cannot tell clients apart, so they all share one limit on each path. That covers sign-in, and also the OAuth paths MCP clients use: registration (5 requests a minute), tokens (20) and authorisation (30). One client can lock everyone out of sign-in, and stop connected apps from getting or refreshing a token. The same happens to requests whose header holds no valid address.

Two mistakes give no warning:

- A proxy in front of an `http` address, with neither setting.
- A proxy that is missing from `TRUSTED_PROXIES`.

Lumen then takes that proxy for the client. Everyone behind it is recorded with its address, and shares one client's limits, such as 10 sign-in attempts a minute. A proxy on the same machine, which connects from `127.0.0.1` or `::1`, gets the higher shared sign-in limit of 60.

To check your settings, sign in from a network whose public address you know. Then open the audit log. The entry must show that address. For IPv6, it shows only the first half, which names the network.

The limits are counted in the server's memory. Two server processes count separately.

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

To give the rota a page of its own, or show it on a record, see "Add a screen" in the README of `@velvet-tiger/lumen-web`.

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

## Point at items in another system

A record can point at an item in another system, such as a ticket in your help desk. This is an **external reference**. Lumen keeps the item's id and a small snapshot: its name, summary, status and link. A **provider** is the code that reads one system. Without one, no record points anywhere.

This provider reads a made-up help desk over HTTP.

1. Install `zod`, as in step 1 of the last section, if you have not yet.

2. Write the provider. Create `src/server/deskProvider.ts`:

   ```ts
   import { defineExternalRefProvider } from '@velvet-tiger/lumen-server'
   import type { InstanceProvider } from '@velvet-tiger/lumen-server'
   import { z } from 'zod'

   const ticketSchema = z.object({ id: z.string(), title: z.string(), state: z.string() })

   export interface DeskSettings {
     /** The desk's address, with no slash at the end. */
     readonly address: string
     readonly token: string
   }

   /** `settings` is a function, so they are read when the web service starts and not when this file is imported. */
   export function deskProvider(settings: () => DeskSettings): InstanceProvider {
     return defineExternalRefProvider({
       declaration: {
         name: 'acme_desk',
         displayName: 'Acme Desk',
         objectTypes: [{ name: 'ticket', displayName: 'Ticket' }],
         searchable: true,
       },
       create: ({ logger }) => {
         const { address, token } = settings()
         const pageOf = (id: string) => `${address}/tickets/${id}`
         const read = (path: string) => fetch(`${address}/api${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) })
         const unavailable = (status: number) => {
           logger.warn('desk: refused', { status })

           return { kind: 'unavailable', reason: 'refused', message: 'Acme Desk refused the request. Ask your Lumen administrator.' } as const
         }

         return {
           // Takes a ticket's number, or the address of its page.
           parseAddress: (input) => {
             const id = input.startsWith(pageOf('')) ? input.slice(pageOf('').length) : input

             return /^[0-9]{1,12}$/u.test(id) ? { objectType: 'ticket', externalId: id } : null
           },

           fetch: async ({ externalId }) => {
             const response = await read(`/tickets/${externalId}`)

             if (response.status === 404) {
               return { kind: 'not_found' }
             }

             if (!response.ok) {
               return unavailable(response.status)
             }

             const ticket = ticketSchema.parse(await response.json())

             return { kind: 'found', snapshot: { displayName: ticket.title, summary: null, status: ticket.state, url: pageOf(ticket.id), source: null } }
           },

           search: async ({ query, limit }) => {
             const response = await read(`/tickets?${new URLSearchParams({ q: query, limit: String(limit) })}`)

             if (!response.ok) {
               return unavailable(response.status)
             }

             const tickets = z.array(ticketSchema).parse(await response.json())

             return {
               kind: 'found',
               items: tickets.map(({ id, title, state }) => ({ externalId: id, displayName: title, description: state, detail: null })),
               createUrl: pageOf('new'),
             }
           },
         }
       },
     })
   }
   ```

3. Read its settings in one place. Create `src/server/deskSettings.ts`:

   ```ts
   import type { DeskSettings } from './deskProvider.ts'

   function setting(name: string): string {
     const value = process.env[name]

     if (value === undefined || value === '') {
       throw new Error(`${name} is not set.`)
     }

     return value
   }

   export function deskSettings(): DeskSettings {
     return { address: setting('DESK_ADDRESS'), token: setting('DESK_TOKEN') }
   }
   ```

   Put `DESK_ADDRESS` and `DESK_TOKEN` in `.env`. Only the server needs them. The worker, the commands and your tests load the instance too, and run without them.

4. Import `deskProvider` and `deskSettings` in `src/server/instance.ts`. Add the provider to the `instance` object:

   ```ts
   externalRefProviders: [deskProvider(deskSettings)],
   ```

5. Say which records may point at a ticket. In `recordTypes`, put this in place of `VENDOR_TYPE`:

   ```ts
   { ...VENDOR_TYPE, externalRefs: [{ provider: 'acme_desk', objectType: 'ticket', label: 'Desk ticket' }] }
   ```

Start the server again. A vendor's page now has an External references panel, where an editor finds a ticket by its name. The MCP tools and the guide for agents name Acme Desk.

Lumen does not trust what a provider answers. It cleans and cuts the text, and takes only `http` and `https` links. A method that throws, takes more than 10 seconds or answers in the wrong shape becomes a message that the system is unavailable. One person may search a provider 40 times a minute in a workspace, and everyone in it together 120 times.

The log names the method that failed and the kind of error. It leaves out the error's message, which could hold a search or a contact. Log the detail you need with `logger`, as `unavailable` does above. Log ids and codes only.

`create` gets a `logger` and `now()`, and nothing else. A token in your settings is for the whole app, so every workspace shares what it can read:

- An editor or an owner in any workspace can search all of it by name, and add any item by its id.
- If the provider lists contacts, anyone who can read a record can read the contacts of the items it points at.

Give the token the least access that works. Lumen has no place to store a different one for each workspace, because a stored secret must be sealed, and never shown or logged.

When you take a provider out of the list, the references it made stay. They keep their last snapshot, and a person can remove them.

### Kelpie

Lumen comes with a provider for the Kelpie CRM, turned off. To turn it on:

1. Import `KELPIE_PROVIDER` from `@velvet-tiger/lumen-server`, and add it to `externalRefProviders`.
2. Say which records may point at a Kelpie item, in the `externalRefs` of each type. The object types are `company`, `deal`, `opportunity` and `partnership`:

   ```ts
   { ...VENDOR_TYPE, externalRefs: [{ provider: 'kelpie', objectType: 'company', label: 'Kelpie company' }] }
   ```

   Without this, a workspace can connect to Kelpie and no record can point at anything there.
3. Set one more setting:

   | Setting | Holds |
   |---|---|
   | `SECRET_ENCRYPTION_KEY` | 32 random bytes in base64: `openssl rand -base64 32`. It seals each workspace's Kelpie key. Without it, saved keys cannot be read |

The server and the worker need it only while Kelpie is on. A workspace owner connects Kelpie in Settings. Disconnect every workspace before you turn Kelpie off, or Kelpie goes on sending to an address that no longer answers. The sealed keys of a workspace you did not disconnect also stay in the database. The server logs how many when it starts. To delete them, turn Kelpie on again and disconnect each workspace.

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

## Update Lumen

`CHANGELOG.md` in this package says what changed in each release. Its "When you update" parts say what your app must change.

1. Read "When you update" for every version between yours and the new one.
2. Back up the database. A migration cannot be undone.
3. Install the new version of this package and of `@velvet-tiger/lumen-web`. Both must have the same version.
4. If your app installs `zod`, `drizzle-orm` or `react` itself, move each to the version the changelog names.
5. Check the types of your app, and run its tests. If you have tables of your own, apply your migrations to a new database too: `migrateScratchDatabase` does that.
6. Build the UI again.
7. Stop the server and the worker. Run `npx --no-install lumen migrate`, then start both.

Release the server and the built UI together. A person with a tab open keeps the old UI until they load the page again.

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-server` | The start functions, the built-in record types, and what your own type, routes, tools and providers are made of |
| `@velvet-tiger/lumen-server/schema` | The tables your own table may reference |
| `@velvet-tiger/lumen-server/testing` | `migrateScratchDatabase(instance)`, for your tests. It needs `TEST_DATABASE_URL` |

If you import `zod` or `drizzle-orm`, install the version this package depends on. Two copies do not work together.

## Licence

MIT. See `LICENSE`.
