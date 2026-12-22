# @velvet-tiger/lumen-server

The server half of Lumen, a context layer that people and agents share. It holds the REST API, the MCP endpoint, the job worker, the database migrations and the `lumen` command. [`@velvet-tiger/lumen-web`](https://www.npmjs.com/package/@velvet-tiger/lumen-web) is the UI.

> **For testing only.** Lumen patches one security behaviour in `@better-auth/oauth-provider`: reusing a refresh token must end only that token's connection. This package still installs the unpatched version. A fork with the patch will replace it. Do not run a real service on this version.

## What you need

- Node 24 or later
- PostgreSQL 18
- An S3-compatible object store
- A Google OAuth client, for sign-in

## Set up an app

```bash
npm install @velvet-tiger/lumen-server
npm install --save-dev drizzle-kit typescript @types/node
```

`drizzle-kit` is optional. Only `lumen db-generate-instance` uses it. It brings an old `esbuild` that `npm audit` reports. This in your `package.json` replaces it:

```json
"overrides": { "@esbuild-kit/esm-loader": "npm:tsx@^4.21.0" }
```

1. Say where your instance is, in `package.json`. `"type": "module"` is required. Leave out `schema` if you add no tables.

   ```json
   {
     "type": "module",
     "lumen": {
       "instance": "./src/server/instance.ts",
       "schema": "./src/server/db/schema.ts"
     }
   }
   ```

2. Export `instance` from that file. It holds your workspaces, record types and rail.

   ```ts
   import { fileURLToPath } from 'node:url'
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
     migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),
   }
   ```

3. Create the migrations journal at `src/server/db/migrations/meta/_journal.json`. It is needed even when you have no tables.

   ```json
   { "version": "7", "dialect": "postgresql", "entries": [] }
   ```

4. Start the server from a file of your own. `webDirectory` is where your Vite build puts the UI. Every file in it is public.

   ```ts
   import { fileURLToPath } from 'node:url'
   import { startLumenServer } from '@velvet-tiger/lumen-server'
   import { instance } from './instance.ts'

   await startLumenServer({ instance, webDirectory: fileURLToPath(new URL('../../dist/web', import.meta.url)) })
   ```

   A second file calls `startLumenWorker({ instance })` for the background jobs.

5. Put the settings in `.env`. A missing or wrong one stops the server and is named.

   | Setting | Holds |
   |---|---|
   | `DATABASE_URL` | A `postgres://` address |
   | `PORT`, `LOG_LEVEL` | The port, and `debug`, `info`, `warn` or `error` |
   | `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` | The public address, and a random secret of at least 32 characters |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google OAuth client |
   | `AUTH_ALLOWED_DOMAINS` | The Google Workspace domains that may sign in, separated by commas |
   | `SECRET_ENCRYPTION_KEY` | 32 random bytes in base64: `openssl rand -base64 32` |
   | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | The object store |

6. Migrate, seed, invite yourself and start. Node reads `.env` for your own files only when you ask it to.

   ```bash
   npx lumen migrate
   npx lumen seed
   npx lumen bootstrap you@your-domain
   node --env-file=.env src/server/server.ts
   ```

## The `lumen` command

Run it in your app's folder. It reads `lumen` in `package.json`, then `.env.local`, then `.env`. A variable already in the environment wins, then `.env.local`.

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
| `lumen db-generate-instance` | Generates a migration from your schema. Read the SQL before you apply it |

Run `lumen migrate` after every update of this package, before you start the server.

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-server` | The start functions, the built-in record types, and what your own type is made of |
| `@velvet-tiger/lumen-server/schema` | The tables your own table may reference |
| `@velvet-tiger/lumen-server/testing` | `migrateScratchDatabase(instance)`, for your tests. It needs `TEST_DATABASE_URL` |

If you import `zod` or `drizzle-orm`, install the version this package depends on. Two copies do not work together.

TypeScript needs `"skipLibCheck": true`, because Drizzle's own types name database drivers you do not have.

## Licence

MIT. See `LICENSE`.
