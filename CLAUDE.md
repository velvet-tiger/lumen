# Lumen: agent instructions

Lumen is a **context layer** for an organisation. It holds what the organisation knows about itself: its handbook, vendors, contracts, projects, systems and people. People use it in a web UI. Agents read and maintain it over MCP and a REST API. It is a general product, made as npm packages (ADR-0032).

This repository also holds the first app built on it, Literad's, in `apps/literad/`. Literad and Nextrad use it internally. It is not part of the Literad product, and Literad's operators never see it.

## Start here

- What is built, and what to work on next: [`apps/literad/docs/plans/state-tracker.md`](apps/literad/docs/plans/state-tracker.md). Read it first.
- The full plan, with every decision so far: [`apps/literad/docs/plans/plan.md`](apps/literad/docs/plans/plan.md). Only items in its §12 "Decided" table are decided. Everything else is a proposal.
- Decisions with lasting architectural weight: [`docs/adr/`](docs/adr/index.md).
- How an app changes its brand, types and settings: [`docs/customisation/`](docs/customisation/index.md). What is particular to Literad's app: [`apps/literad/docs/customising.md`](apps/literad/docs/customising.md).
- Lumen's docs are in [`docs/`](docs/index.md) and name no app except as an example. Literad's are in [`apps/literad/docs/`](apps/literad/docs/index.md).

## How the code fits together

- **One service layer.** `packages/server/src/services/` holds the behaviour and knows nothing about HTTP. REST routes (`packages/server/src/routes/`) and MCP tools (`packages/server/src/mcp/tools/`) are thin adapters over it. The UI calls the REST API through `packages/web/src/api/`.
- **Workspace scope in one place.** Every query on workspace-owned rows goes through `packages/server/src/db/workspaceScope.ts` (`withinScope`).
- **Audit in the same transaction.** Every security event writes an audit entry in the same transaction as its change (ADR-0004). The registry is `packages/server/src/audit/events.ts`. Entries and logs carry ids, never email addresses.
- **Records.** One generic `record` table with a type registry in `packages/server/src/records/` (ADR-0006). Every write makes one revision (ADR-0013) and uses optimistic concurrency (`If-Match`). An MCP write must carry a change summary and sources.
- **Activity feed.** `GET /v1/workspaces/:slug/activity` and the `activity` section kind (`packages/web/src/activity/`) show a workspace's changes from its revisions, not the audit log (VEL-551). Only a person's session reaches it, and a viewer never sees a change made while its record was a draft.
- **Core and instance.** Core never names a brand, workspace, entity or tag, and never imports an app. This instance's choices live in `apps/literad/src/` as plain values. Its entry files pass them to core (ADR-0032). They import core only through its public entries: `@velvet-tiger/lumen-server`, `@velvet-tiger/lumen-server/schema` (tables an instance table may reference), `@velvet-tiger/lumen-server/testing`, `@velvet-tiger/lumen-web` and `@velvet-tiger/lumen-web/styles.css`. The app never uses a path into `packages/`, and the two packages do not import each other. A test may read the other package's source by path, to check the two agree. `packages/server/src/instance/coreImports.test.ts` guards all of this. Every export there is public API, so add one only when an instance needs it. Core checks the whole instance at start-up (`checkServerInstance`, `mountLumen`).
- **An instance's own routes and tools.** An instance declares operations in `extensions` (ADR-0033). Core builds the REST route and the MCP tool from each one. An operation gets its tables only through `packages/server/src/db/extensionData.ts`, which takes its workspace condition from `withinExtensionWorkspace` in `workspaceScope.ts`. Every call it makes on its tables or on core's services goes through `packages/server/src/extensions/operationLife.ts`, which refuses one after the operation or beside an open write. A new helper must too. Never give an extension a database handle. Guide: [`docs/customisation/server.md`](docs/customisation/server.md).
- **Outside systems.** An instance lists its external reference providers in `externalRefProviders` (ADR-0026, "Providers from an instance"). Kelpie is one, `KELPIE_PROVIDER`, and core must run without it. So never use a Kelpie service, route, job or word outside the `kelpie` branch in `server.ts`, `worker.ts` and `app.ts`. Take the names in tool and guide text from the providers' declarations. An instance's own provider always goes through `packages/server/src/externalRefs/guardedProvider.ts`. A stored reference can name a provider that is no longer listed, so every reader must cope with that.
- **An instance's own screens and panels.** A section shows a `screen` by key, a layout places `panel:<key>`, and the app passes the components to `mountLumen` (ADR-0034). `packages/web/src/instance/` checks the keys when the rail loads, and holds the boundaries and everything such a component may import. Its types are narrow copies of core's, so never pass one a `LumenRecord` or a router type. Guide: [`docs/customisation/web.md`](docs/customisation/web.md).
- **Tests.** Core tests in the `server` Vitest project pass in a neutral fixture instance from `packages/server/src/testing/fixtureInstance/`. A test that spawns a command runs `command.ts` there. Web tests use the brand in `packages/web/src/testing/brand.ts`, and the fixture's screen and panel beside it. The `instance` project tests the real instance files.

## Rules that never bend

- **Lumen never holds patient data, secrets, credentials or HR data.** Not in records, seed data, test fixtures, docs or commits. HR data lives in Xero. A record may say *where* a secret lives ("in the hosting dashboard for service X"), never the secret. An API key's secret is never stored, only its hash (ADR-0014).
  - One exception: a secret Lumen must send again is stored sealed with AES-256-GCM, only where an ADR names it. Today that is the Kelpie Cloud workspace key (ADR-0024) and each Kelpie webhook's signing secret (ADR-0028). The value never goes into a log, an answer or a fixture.
- **Don't read or print `.env` files.** Use `apps/literad/.env.example` for reference.
- **The UI and agents use the same API.** No UI-only endpoints and no MCP-only behaviour.
- **Every workspace-owned row carries a workspace id.** A record in a workspace the caller can't reach answers "not found".
- **Don't invent a vendor's behaviour.** For Better Auth, Kelpie Cloud, the hosting provider and every other outside system, say what you verified, what you read in their docs, and what you assumed. Mark each.
- **Don't write an inference into the docs as a decision.** Mark it as a proposal or an assumption to confirm, or ask.
- **Kelpie owns external people and companies.** Lumen links to Kelpie records and keeps only a small cached snapshot. It never copies them.

## Domain terms (do not invent others)

| Term | Meaning |
|---|---|
| **Workspace** | The data boundary. Every record belongs to exactly one. Literad's app starts with **Company**, **Nextrad** and **Literad** |
| **Platform account** | A login, shared across workspaces. Signs in with Google Workspace. Not the same as a Person |
| **Platform admin** | Creates workspaces and invites accounts |
| **Workspace role** | Owner, editor or viewer, per workspace |
| **Record** | Any item of content. Every record has the same envelope (title, owner, status, tags, body, typed fields, review date, revision) |
| **Type** | What kind of record: Page, Vendor, Contract, Project, System, Person, and the compliance types Framework, Obligation, Control and Evidence. Declared in code in the type registry |
| **Page** | A handbook page. Pages nest into the handbook tree |
| **Vendor** | A system or service provider we buy from or outsource to |
| **Contract** | One contract with a Vendor, signed by one contracting entity. A Vendor has many Contracts; each links to one Vendor with "For" |
| **Project** | Something we run or operate |
| **System** | Something we build and deploy for a Project |
| **Person** | One of our internal people. Lives in one workspace, like any record. A record's owner is always a current Person in the same workspace (ADR-0031) |
| **Tag** | An area of the business (HR, IT, Software engineering, …) used to group records. Each workspace has its own list. Called a capability before VEL-529 |
| **Link** | A named relation between two records. Links may cross workspaces. An owner shows as a derived `owned_by` link |
| **Revision** | One saved change to a record, with actor, surface, change summary and sources |
| **Proposal** | An agent's change held for a person's approval (later phase) |
| **External reference** | A pointer from a Lumen record to an item in an outside system, with a cached snapshot: display name, summary, link, and status (such as a pipeline stage). Adding or removing one makes a revision; a refresh does not. An item the outside system no longer has is marked gone |
| **Provider** | The code that knows one outside system for external references: its object types, how to fetch a snapshot, and how to read a pasted id or address. Kelpie's is in core, and an instance may add its own. Literad lists Kelpie only |
| **Kelpie reference** | An external reference whose provider is Kelpie. It points at a Kelpie company, deal, opportunity or partnership |
| **Contracting entity** | A legal entity that signs a contract or is bound by a policy. A managed list a platform admin keeps (ADR-0025). In Literad's app they are Literad and Nextrad, which are separate, with no parent entity |
| **Surface** | Where a change came from: UI, API, MCP, or CLI for `make` commands. A CLI change has the actor **operator**, with no account |
| **Connection** | One approval of an MCP client by a person on the consent page: the ticked workspaces and read or write access. Shown as a **connected app**. Its tokens act as an **OAuth grant**, for that person only. Each approval is its own connection |

## Stack

The stack is still a proposal in the plan's §12, not a recorded decision.

| Layer | Choice | State |
|---|---|---|
| Language | TypeScript 7 on Node 24 or later. Node runs the `.ts` files directly (type stripping), so only erasable TypeScript is allowed | Built |
| Server | Hono on `@hono/node-server` | Built |
| Database | PostgreSQL 18 (Docker locally), Drizzle, postgres.js | Built |
| Jobs | pg-boss, in a separate worker process | Built |
| UI | React, Vite, React Router, Tailwind, shadcn/ui on Radix. Tokens in `packages/web/src/styles.css`, kit in `packages/web/src/components/ui/`. Markdown through react-markdown, never raw HTML | Built |
| Tests | Vitest. Server tests against real Postgres in Docker. UI tests in jsdom with Testing Library | Built |
| Lint | oxlint. No formatter | Built |
| Auth | Better Auth, pinned at exactly 1.7.28. Google sign-in only, at `/v1/auth`. Organization plugin for workspaces (ADR-0003), API key plugin (ADR-0014), and `@better-auth/oauth-provider`, as Lumen's fork, with `@better-auth/cimd` for MCP clients (ADR-0019) | Built. OAuth not yet tried with Claude.ai (VEL-550). D2 still open (VEL-513) |
| MCP | `@modelcontextprotocol/server`, pinned at exactly 2.4.0. Stateless Streamable HTTP at `/mcp`, bearer tokens only (ADR-0016) | Built |
| Object storage | S3-compatible through `@aws-sdk/client-s3` behind `ObjectStore` (ADR-0023). SeaweedFS locally | Built locally. Hosted provider waits on D4 (VEL-511) |
| Hosting | Pending the region decision (VEL-511) | Not built |
| Secrets | AES-256-GCM through `node:crypto`, under `SECRET_ENCRYPTION_KEY` (ADR-0024) | Built |

**`@better-auth/oauth-provider` is an alias for Lumen's fork**, in `packages/better-auth-oauth-provider/`. Its `dist/` is upstream's build plus `lumen.patch`, and is committed. Never edit it by hand. `node check-fork.ts` in that folder proves what it holds. A Better Auth upgrade follows `REBASING.md` there, and needs one `npm install --force`.

**There must be one copy each of `better-auth`, `@better-auth/core` and the OAuth provider.** The root `overrides` hold the first two to the server's version. The server, the worker and `lumen member` refuse to start on a second copy, through `packages/server/src/auth/betterAuthInstall.ts`. `npm ls` does not show the problem.

**Audit with `make audit`, never `npm audit` alone.** `npm audit` asks about the fork's name, which has no advisories. Run `make audit` with the other checks after any change to a dependency, and before every release.

## Commands

Run `make help` for the full list. Docker must be running.

| Command | Does |
|---|---|
| `make setup` | First run after cloning. Installs dependencies, creates `apps/literad/.env` from the `.env.example` beside it, generates `SECRET_ENCRYPTION_KEY`, starts the containers and migrates |
| `make dev` | Starts the containers, migrates, runs the API and the Vite dev server. Open the address Vite prints |
| `make test` | Starts the containers and runs Vitest. Fails rather than skips without a test database or bucket |
| `make typecheck` | `tsc` for the packages and the app |
| `make lint` | oxlint |
| `make audit` | `npm audit`, then asks npm for advisories against the upstream version of the OAuth provider that the fork holds. Fails on one, and when npm cannot be asked. Needs the network |
| `make worker` | Runs the background job worker. Its jobs are defined in `packages/server/src/jobs/`. Needs `SECRET_ENCRYPTION_KEY` when the instance lists Kelpie, as Literad does |
| `make migrate` | Applies core's migrations, then the instance's, then pg-boss's schema. Safe to re-run |
| `make seed` | Creates the instance's workspaces, starter tags and contracting entities if missing. Safe to re-run |
| `make bootstrap EMAIL=...` | Makes the first platform admin (ADR-0030). On a server with no shell, set `BOOTSTRAP_ADMIN_EMAIL` instead |
| `make invite EMAIL=...` | Invites an address to sign in |
| `make admin EMAIL=...` | Makes an existing account a platform admin. Gives no workspace access |
| `make member EMAIL=... WORKSPACE=... ROLE=... [CHANGE=yes]` | Gives an account a role in a workspace. Changes an existing role only with `CHANGE=yes` |
| `make revoke EMAIL=...` | Revokes an address and ends its sessions. Never delete the invitation row instead |
| `make reinstate EMAIL=...` | Clears a revocation |
| `make db-generate` | Generates a core migration from `packages/server/src/db/schema/` |
| `make db-generate-instance` | Generates an instance migration. For an empty one, run `npm run db:generate:instance -- --custom --name <name>`. Most instances never need it (docs/customisation/server.md) |
| `make build` | Builds the UI into `apps/literad/dist/web`, which the server serves |
| `make verify-packages` | Builds and packs both packages and the OAuth provider fork, checks what is in them, then installs and runs them in a new app in a temporary folder. The app's files are the code blocks in the packages' READMEs. Fails if the app has an unpatched OAuth provider or two copies of a Better Auth package. Needs the network. Run it after a change to a manifest, a public entry, a build file, a migration, a package README or the `lumen` command |

The migrate, seed, account and `db-generate-instance` targets wrap the server package's `lumen` command, which is what an adopter runs: `lumen migrate`, `lumen invite <email>`. Core's messages name `lumen`, never `make`. It reads the instance and schema paths from the `lumen` key in `apps/literad/package.json`, then `.env.local`, then `.env`. The environment wins. Run it through `make` or `npm run`, which ask for the source and not `dist/`.

### Configuration

- Read configuration only through `packages/server/src/config.ts`. Nothing else reads `process.env`.
- Postgres and the object store have no fixed host port. `make up` writes the assigned ports and local storage settings into `apps/literad/.env.local`, which overrides `apps/literad/.env`.
- `SECRET_ENCRYPTION_KEY` is in `apps/literad/.env`. `make` moves a `.env` left at the repository root there before anything reads or creates one. If both exist, it changes neither and says which is used.
- Run Compose through `make`. The Makefile names the project after the repository's folder, so each checkout and worktree keeps its own data. `docker compose` alone refuses to run.
- Each package exports its TypeScript source under the `lumen-source` condition and `dist/` by default. Everything here asks for the source: `node --conditions=lumen-source`, Vite, Vitest, `tsc` and the `lumen` command. So nothing here needs a build, and a stale `dist/` changes nothing. `npm run build --workspace packages/server` writes one, through `build-package.ts`.
- Tailwind's own `@import` ignores that condition, so `apps/literad/src/web/main.tsx` imports `@velvet-tiger/lumen-web/styles.css` from the script and not from a stylesheet (ADR-0032).
- The first release, 0.1.0, is prepared. It is not on npm until the owner publishes it. The process is [`docs/releasing.md`](docs/releasing.md). Only the owner runs `npm publish`, never an agent. The packages are for testing only, until Lumen can be told which proxy header holds a client's IP address (VEL-511).
- The API and the worker refuse to start without a valid `SECRET_ENCRYPTION_KEY` (32 random bytes, base64) when the instance lists Kelpie, as Literad does. Without Kelpie it may be left out, and is still checked when set. The API also refuses to start with `BOOTSTRAP_ADMIN_EMAIL` outside `AUTH_ALLOWED_DOMAINS`.
- The API also refuses to start when `BETTER_AUTH_SECRETS`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT` is set. Better Auth reads these itself, and they would override Lumen's settings.

## Repository layout

```
lumen/
├── AGENTS.md          # This file
├── CLAUDE.md          # Copy of this file's hand-written part, kept in step by Automatic
├── Makefile           # The commands above. Passes the app's own to apps/literad/Makefile
├── package.json       # The npm workspaces, and the scripts `make` runs
├── build-package.ts   # Builds one package into its `dist/`. Each package's `build` script runs it
├── release-version.test.ts # Fails when a release misses a file that holds the version (docs/releasing.md)
├── verify-packages.ts # `make verify-packages`. verify-packages-app.ts reads the app it installs into from the packages' READMEs, verify-packages-page.ts runs the built page in jsdom, and verify-packages-registry.ts stands in for npm, so the app gets what was just packed
├── vitest.config.ts   # One config for every test, as three projects: `server`, `instance` and `web`
├── packages/
│   ├── better-auth-oauth-provider/ # `@velvet-tiger/better-auth-oauth-provider`, the fork of Better Auth's OAuth provider. `upstream/` holds the npm tarball it comes from
│   ├── server/            # `@velvet-tiger/lumen-server`. `package.json` names its public entries
│   │   ├── bin/lumen.js   # The `lumen` command. Loads src/cli.ts, or dist/cli.js once installed
│   │   ├── drizzle.config.ts # For core's migrations
│   │   ├── tsconfig.build.json # What goes in `dist/`: the public entries and what they import. Each package has one
│   │   └── src/
│   │       ├── config.ts      # Parses the environment. The only reader of process.env
│   │       ├── app.ts         # createApp(deps): the Hono app
│   │       ├── index.ts       # What an instance may import from the server
│   │       ├── server.ts      # startLumenServer(): the web service
│   │       ├── worker.ts      # startLumenWorker(): the job worker
│   │       ├── cli.ts         # Reads the app's `lumen` config and `.env` files, then calls runLumenCommand()
│   │       ├── runLumenCommand.ts # Runs migrate, seed, the account commands and db-generate-instance
│   │       ├── services/      # Behaviour. Knows nothing about HTTP
│   │       ├── routes/        # Thin HTTP adapters over services/
│   │       ├── mcp/           # The /mcp endpoint, auth and tools/ (thin adapters over services/)
│   │       ├── db/            # Connection, schema, migrations, workspace scope, reads and writes, seed
│   │       ├── extensions/    # An instance's own operations: the public types, the start-up check and what runs them (ADR-0033)
│   │       ├── records/       # The record type registry, list sorts and layouts (ADR-0029)
│   │       ├── auth/          # Better Auth setup, sign-in policy, invitations, OAuth provider, admin CLI tools
│   │       ├── audit/         # Audit event registry and the one writer
│   │       ├── jobs/          # pg-boss jobs. `jobSender.ts` queues a job inside a caller's transaction
│   │       ├── search/        # `SearchIndex` and its Postgres implementation (ADR-0022)
│   │       ├── storage/       # `ObjectStore` for attachments: S3 and in-memory
│   │       ├── externalRefs/  # External reference providers: Kelpie's, the check and wrapper for an instance's own, and the search budget each has (ADR-0026)
│   │       ├── kelpie/        # Kelpie Cloud client, webhook signatures, member matching
│   │       ├── compliance/    # Pure coverage rules for a Framework
│   │       ├── crypto/        # Sealing secrets with AES-256-GCM
│   │       ├── rateLimit/     # Per-credential request and write limits (ADR-0017)
│   │       ├── instance/      # The instance contract: types, parsers and the start-up check
│   │       └── testing/       # Test helpers and `fixtureInstance/`
│   └── web/               # `@velvet-tiger/lumen-web`, the React UI
│       └── src/           # `records/` holds the generic record screens, drawn from each type's layout. `instance/` holds what an instance's own screens and panels get and use (ADR-0034)
├── apps/
│   └── literad/           # Literad's app. Imports the packages by name, never by path (ADR-0032)
│       ├── Makefile       # Containers, `.env`, migrations, account commands
│       ├── docker-compose.yml # Local Postgres and SeaweedFS. Run it through `make`
│       ├── .env.example   # `make setup` copies it to `.env`
│       ├── vite.config.ts # Builds the UI into `dist/web`
│       ├── README.md      # How to run it, set up sign-in and workspaces, and take access away
│       ├── docs/          # Literad's own docs: the plan, the state tracker, its ADRs, its product and compliance choices
│       └── src/           # `server/` holds the entry files, settings, record types, layouts and sections. `web/` holds the brand and index.html
└── docs/                  # Lumen's docs
    ├── context/       # What Lumen is, and its domain terms
    ├── architecture/  # How it is built
    ├── adr/           # Architectural decision records
    ├── releasing.md   # How to publish the packages
    └── customisation/ # How an app changes its choices without editing core code
```

Ask before adding a new top-level directory.

## Work tracking

- Linear workspace **velvet-tiger**, team **Velvet-tiger** (key `VEL`), project **Lumen** (`P-VEL-8`), milestones L0 to L4.
- Name the Linear issue in every commit message and pull request title, for example `VEL-515: Scaffold the app`.
- Issues moved from the Literad workspace (team `LIT`) in December 2026. Each old `LIT-n` is now `VEL-(n+506)`. Older text in the SQL migrations and the patches still uses `LIT-n`; read it with that mapping.
- Issues cite the plan as `docs/lumen/plan.md`. That is an old path, and so is `docs/plans/plan.md`. Both mean [`apps/literad/docs/plans/plan.md`](apps/literad/docs/plans/plan.md). Section numbers are unchanged.

## Keeping the docs true

- When work lands, update [`apps/literad/docs/plans/state-tracker.md`](apps/literad/docs/plans/state-tracker.md) in the same change. Tick an item only when the code exists and is tested.
- When a decision is made, move it to the plan's §12 "Decided" table. If it shapes the architecture, also write an ADR from [`docs/adr/template.md`](docs/adr/template.md). A decision about Literad's app alone goes in `apps/literad/docs/adr/`. Both folders share one series of numbers.
- Never put a Literad-only fact in `docs/` or in a package. A guide in `docs/customisation/` is written for any app, with paths from the app's own folder.
- When a change needs something from an app's developer, add it to "When you update" under "Unreleased" in `packages/server/CHANGELOG.md` in the same change. `docs/releasing.md` lists what counts: a core migration, a new refusal code, a field added to a core type, and more. That file is published, so it names no app and no Linear issue.
- Keep this file current as the stack, commands and layout settle.
- Everything from Automatic's "rules start" HTML comment down is generated by Automatic and rewritten on each sync. Edit only above it. Don't quote that comment literally in this file: Automatic matches the quoted text as the real marker and drops everything after it.
- Automatic's managed `.gitignore` block lists `AGENTS.md` and `CLAUDE.md` by mistake. Two lines below the block re-include them. Remove those lines once Automatic is fixed.
- Use Australian English. Keep sentences short.

## Outside this repository

This repository is cloned at `projects/lumen/lumen` inside the Literad workspace, a folder that is not under version control. Some docs point to material there or in sibling folders on the maintainer's machine. Those paths will not exist in another clone. Don't depend on them from code.

| What | Where |
|---|---|
| Literad workspace instructions | `../../../AGENTS.md` |
| Literad product design (not Lumen) | `../../../docs/literad/design.md` |
| Adva API research | `../../../projects/adva-integration/api-exploration.md` |
| Kelpie, the CRM Lumen links to | `~/working/velvet-tiger/kelpie` (docs in `docs/`, code in `kelpie-crm/`) |
