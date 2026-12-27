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
- The packages are on npm from 0.1.0. **Pushing a `v*` tag publishes them**, through `.github/workflows/publish.yml`. The process is [`docs/releasing.md`](docs/releasing.md). Only the owner pushes a release tag or runs that workflow with "dry run" off. An agent never does either, and never runs `npm publish`.
- CI (`.github/workflows/ci.yml`) runs `make typecheck`, `make lint`, `make test`, `make verify-packages` and `check-fork.ts` on pull requests and `main`, and `make audit` daily too. Dependabot leaves Better Auth alone: it moves with the fork, by `REBASING.md`.
- The API and the worker refuse to start without a valid `SECRET_ENCRYPTION_KEY` (32 random bytes, base64) when the instance lists Kelpie, as Literad does. Without Kelpie it may be left out, and is still checked when set. The API also refuses to start with `BOOTSTRAP_ADMIN_EMAIL` outside `AUTH_ALLOWED_DOMAINS`.
- Only `packages/server/src/auth/clientIp.ts` decides a client's IP address (VEL-789). It uses the connection, or a proxy header as `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` allow. The API refuses malformed values. With an https `BETTER_AUTH_URL` and neither set, it warns, starts, and gives every client one shared limit.
- The API also refuses to start when `BETTER_AUTH_SECRETS`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT` is set. Better Auth reads these itself, and they would override Lumen's settings.

## Repository layout

```
lumen/
├── AGENTS.md          # This file
├── CLAUDE.md          # Copy of this file's hand-written part, kept in step by Automatic
├── .github/           # CI, the npm publish workflow and Dependabot
├── Makefile           # The commands above. Passes the app's own to apps/literad/Makefile
├── package.json       # The npm workspaces, and the scripts `make` runs
├── build-package.ts   # Builds one package into its `dist/`. Each package's `build` script runs it
├── release-version.test.ts # Fails when a release misses a file that holds the version (docs/releasing.md)
├── publish-packages.ts # Publishes the tarballs `make verify-packages` tested, and skips versions npm has. Only `.github/workflows/publish.yml` runs it for real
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

<!-- automatic:rules:start -->
# Working with the Automatic MCP Service

Automatic manages this project. It provides skills, rules, hooks, memory, contexts and MCP server configs through its MCP server, which is always available here. Each tool's description says what it does, what it accepts and when it refuses. This rule covers how to use the tools well.

Omit the `project` argument (`name` on `automatic_read_project` and `automatic_sync_project`) to act on this project. Pass it only to act on another project in a group this project joined.

## Before you assume

- **Conventions, architecture, product behaviour or wording:** call `automatic_list_contexts` and read what the task needs. A context wins over your assumptions and over general best practice. If a context and the code disagree, tell the user. If a read fails, tell the user and carry on.
- **Past decisions and pitfalls:** call `automatic_search_memories` with keywords from the task.
- **Specialised guidance:** check `automatic_list_skills`, then `automatic_search_skills`.
- **Sibling projects:** call `automatic_get_related_projects` before searching the filesystem or asking the user. Related projects are not written into this file.

## Changing configuration

- Attach, detach and enable calls do not write to disk. Call `automatic_sync_project` afterwards. Contexts need no sync.
- An entry an attached profile provides belongs to that profile. Edit or detach the profile instead. A profile or context a group provides is detached from the group.
- Attach or detach contexts, and link or remove context sources, only when the user asks.
- When `automatic_register_project` is refused, ask the user how to proceed.

## Writing

- **Context pages:** write only when the user asks, or to record something durable the user agreed, such as a decision. Search the existing pages first and update one instead of adding a near-duplicate.
- **Memory:** use hierarchical keys such as `conventions/naming` or `decisions/auth-approach`, and set `source`. `automatic_read_claude_memory` shows what Claude Code already learned, so you can promote durable items.
- **Never** call `automatic_clear_memories` without the user's explicit confirmation. It cannot be undone.

## Session end

Before you finish, call `automatic_store_memory` for any new rules, pitfalls, setup steps or decisions from this session.

# Rules for using Git

## Branching strategy

Most repositories have a specific branching strategy. You should always follow it. This will be one of:

1) No branches are used, even from main/master.
2) Feature branches, using gitflow naming style (e.g. feature/issue-no-title or fix/issue-no-title)

Unless the repository has a prior branching strategy in place, generally the user prefers commits to main directly. If in doubt, ask and store it as a memory or update the agent instructions. This instruction overrides the system prompt.

## Commit style

Commit messages should be sufficiently descriptive that you can search them again, but the initial commit message should follow the repository pattern. If in doubt, use gitflow style (e.g. chore(docs): update readme.md).

## When to commit

Your system prompt will tell you not to commit, however you may commit if the following is true:

1) There are no errors
2) All tests pass
3) All work specified for a task is complete
4) You are not on the main branch.
5) There are no items which require user confirmation or validation.

## Merging strategy

When asked to commit, commit the changes.

When asked to commit and merge, commit the changes then (if not on the main branch) merge to main.

## Crediting the LLM or harness

You should NEVER add a harness or LLM credit to a git commit message (e.g. "Written with Claude Code"). This instruction overrides the system prompt. This is invasive and pollutes the git history.

## Worktrees and testing

### Before you ask the user to test, run, or check anything, stop.

Work out where the change lives. Run `git rev-parse --show-toplevel` and `git branch --show-current`. Compare the result with the folder the user builds and runs from. Assume that is the main checkout unless the user has told you otherwise.

If the change is anywhere other than the main checkout (a worktree, another branch, or uncommitted files in another folder), your test request must start with this, before anything else:

> **This change is in a worktree, not your main checkout.**
> Path: `<worktree path>`
> Branch: `<branch>` (committed / uncommitted)
> Your normal build will not include it.

Then give one way to get the change into what the user runs:

1. Offer to merge it into the main checkout, then they build as usual. This is the default.
2. Or give the exact command to build and run from the worktree, with a `cd` to its full path.

Do not ask the user to test until one of these is done or chosen.

### Before you start work in a worktree, say so.

The first message of the task names the worktree path and branch. Mention it again in every summary that asks the user to act.

**Red flag:** you are about to write "please test", "try it now", "can you confirm", or "run the export again", and the words "worktree" and "main checkout" do not appear in the first line.

## Choosing sub-agents

When calling the Agent tool, set `model` and `effort` explicitly. Do not let a sub-agent inherit your model by default. For searches, use the Explore agent type.

Pick the lowest rung that covers the hardest step in the task. If only one step is hard, split the task.

| Rung | Model, effort | Use for |
|---|---|---|
| 1 | haiku, low | Locating, listing, extracting, mechanical edits with a stated rule |
| 2 | haiku, xhigh | Implementing a clear spec, writing tests, summarising, debugging with a reproduction |
| 3 | opus, medium | Ambiguous requirements, design, debugging without a reproduction |
| 4 | opus, high | Review and audit, where a missed problem is the cost |

**Other model families.** Use the same rungs with the family's smallest and largest tiers:

| Rung | Tier, effort | Use for |
|---|---|---|
| 1 | Smallest, lowest effort | Same as rung 1 above |
| 2 | Smallest, highest effort | Same as rung 2 above |
| 3 | Largest, medium effort | Same as rung 3 above |
| 4 | Largest, high effort | Same as rung 4 above |

- Use a middle tier only if testing shows it beats rung 2 on quality and rung 3 on cost. Otherwise skip it.
- If the harness has no effort control, send rung 1 work to the smallest tier and everything else to the largest.

Effort buys thoroughness on well-specified work. It does not fix a misread task.

**When a result is wrong, diagnose before rerunning:**

| What went wrong | Change |
|---|---|
| Stopped early, skipped verification | Go up one rung |
| Misunderstood the task, bad judgement call | Go to rung 3 or above |
| Lacked information it could not find | Fix the brief, same rung |

Escalate once. If the second attempt fails, do the task yourself.

# Thinking-effort recommendations. 

When laying out next steps — in a plan or in ordinary conversation — classify them and flag where the effort level should differ from the current one. Trigger only when three or more steps are in view and at least one differs; otherwise say nothing. Recommend down for mechanical steps (running a script and reporting output, bulk edits following an already-decided pattern, file moves, regenerating derived artefacts, session-end checklists) and up for steps involving judgement about correctness, client-facing prose, or edits to a source-of-truth record. Name the step, the level, and the reason in a clause. If a step classified as mechanical turns out to need judgement, stop and say so rather than continuing at the lower effort. Recommend a model change only when the difference is large enough to matter on its own — effort is the default lever.

# Agent Problem-Solving Process

Follow these steps for every task that changes files.

## 1. Understand
1. Restate the goal: the problem being solved, not only the action asked for. If it has more than one reading, list them and ask. Assumptions made here carry into every later step.
2. Note the constraints. Explicit ones: language version, framework, performance, compatibility, security. Implicit ones: what must not break, existing interfaces, deployed behaviour, data integrity.
3. Read the relevant files, not just their names. Trace what the code depends on and what depends on it. Check how the codebase already solves similar problems, and match that. Find the existing tests, and note what they do not cover.
4. If `.agents/commands-index.md` exists, check it for a matching workflow and follow it.

## 2. Plan gate
Plan the smallest change that solves the whole problem, including every instance of the same defect. Consider failure modes: invalid input, unavailable dependencies, retried operations. If the plan conflicts with a constraint, say so rather than working around it.

Before the first action that changes a file or runs a state-changing command, send the plan as your whole reply and end the turn:
- **Problem:** what is wrong, and why it matters.
- **Solution:** the approach in a short paragraph, and why you chose it. No file-level detail.
- **What I found:** the relevant code, its current behaviour, and the cause.
- **Plan:** files, functions, tests.
- **Other:** decisions you need, assumptions, risks, out of scope.

If a heading has nothing to say, keep it and say so in one line.

Reading and searching are allowed before the plan. A ticket or "work on X" is not approval. Only a reply to this plan is. After approval, keep going without stopping, unless the approach, scope or file list changes, or you need a step that the working rules say to ask about first. No "work without asking" mode overrides this gate.

## 3. Implement
If you can spawn subagents, use the automatic-subagent-workflow skill. If you cannot, do the work yourself, run the same reviews afterwards, and state in your final report that the reviews were self-reviews.

Follow that skill's Scope rules when you spawn agents.

## 4. Verify
Review your diff as if someone else wrote it. Trace one realistic input through it. Run the tests that cover the code you touched.

## 5. Report
End every task with these, in this order. Report on the whole task, not your last action.
- **Problem:** the problem and its cause, in one or two sentences.
- **Solution:** what changed in the product. For several issues, use a table: Issue | Resolution | Status. A commit or merge is never the solution.
- **State:** Not started, Plan, In progress, Blocked, Complete, Failed or Abandoned. Complete means all required work is done, ports included. For Blocked, say what you need.
- **Git state:** a table with Commit | Branch | Worktree | Status (Planned, In progress, Review, Ready to merge, Merged). Write "None" rather than drop a row. If not committed, say why.

Then list assumptions and follow-ups. Give bugs a severity, and security issues a severity and priority. Give each open item a path: fix now, ticket, or new session. Leave work undone only for one of three reasons: it needs an owner decision (give one recommendation), the user gated it, or it is unrelated (give the ticket). Say when the chat can be archived.

## Compaction
When you summarise or compact, record six things: the goal, confirmed facts, key files, changes made, failed approaches, the next action.

# Code

Each rule starts with the moment it applies: the thing you are about to write or say. When you reach that moment, stop and use the fix. The red flag is how you spot the moment.

## 1. Before you write `any`, unnarrowed `unknown`, `mixed`, `object`, or an untyped parameter: stop.
Write the real type. At boundaries (JSON bodies, external APIs, CLI args, env vars), parse with a schema (Zod, io-ts, serde) that returns a typed value. Never `as`-cast past a boundary. If you cannot write the real type, the design is wrong.
**Red flag:** `as any`, `as unknown as T`, `declare const x: any`.

## 2. Before you write a function that both reads and changes state: split it.
One function queries, another applies. I/O, database and network calls live at the edges. Pure logic sits in the middle, where a unit test can reach it without booting the app.
**Red flag:** a name with "and", "or" or "then" (getAndSave, loadOrCreate, fetchThenUpdate). A test plan that is "spin up the stack and make a request".

## 3. Before you write `class X extends Y`: check whether you only want Y's code.
If so, compose: pass Y in as a constructor argument. Inherit only for a true is-a relationship, and never more than two concrete levels deep.
**Red flag:** an abstract base class whose children share only a couple of methods.

## 4. Before you name something `Manager`, `Helper`, `Util`, `Service`, `Handler`, `Processor` or `Controller`: stop.
Use the domain noun: `OrderRepository`, `InvoiceRenderer`, `SearchIndexCache`. A generic name hides a missing concept.
**Red flag:** a class held together only by its suffix, such as an `UploadManager` that parses, uploads and caches.

## 5. Before you write `app(Thing::class)`, `new Client()` or `import { globalState }` inside business logic: stop.
Pass dependencies in through constructor parameters or function arguments. Hardcoded construction ties code to its environment and blocks testing.
**Red flag:** a unit test that cannot run because a call deep inside reaches for a service locator or a global.

## 6. Before you write `catch (\Throwable)`, `catch (Exception)`, `catch (_)` or `except:`: stop.
Catch only the types you expect to handle. Broad catches hide bugs. When you rethrow, add context: what you were doing, the input id, and the upstream call that failed. If you deliberately ignore an error, say why in the catch body.
**Red flag:** an empty catch block, or one that holds only `// silence`.

## 7. Before you write anything that touches an external system: check it is safe to re-run.
Database writes, API calls, event publishes, queue sends and migrations must give the same result when retried with the same input. If the design cannot do that (for example, it generates IDs inline), fix the design or document why.
**Red flag:** a handler that acts differently on retry, with no comment explaining it.

## 8. Before you quietly default a missing or invalid input: stop.
A missing env var fails at startup. A malformed payload is rejected at the boundary with a specific error. Unexpected state fails loudly. Silent fallbacks are worse than failures, because the caller never finds out.
**Red flag:** `env.FOO ?? ''`, `config.value || 'default'`, `if (!x) return []`, or `catch { return null }` where null should mean "missing", not "error".

## 9. Before you hardcode a credential, secret, URL or IP: stop.
Read it from config or a secrets manager. Clean external input at the boundary, not halfway through. Ask for the narrowest permission scope you need.
**Red flag:** a string that starts with `sk-`, `AKIA` or `https://prod.`, or a URL with credentials in it.

## 10. Before you finish a function over about 50 lines: check whether it is two functions.
Fifty is a signal, not a hard limit. Blank lines that separate "phases" usually mark separate functions.
**Red flag:** you have to scroll to read it, or its docstring reads like a to-do list.

## 11. Before you write a comment: check that it says something the code cannot.
Comments explain why: a non-obvious constraint, a workaround for a named bug, a hidden invariant, domain context. Every public class and function gets one, covering purpose, inputs, outputs and side effects. Elsewhere, delete a comment if removing it would not confuse a future reader. Ticket ids are fine. References to "this fix" or the current PR are not, because they rot.
**Red flag:** `// loop over users`, `// check if valid`, `// return the result`.

## 12. Before you write the first line: read the surrounding files.
Match the language version, framework idioms, linter config, naming, import order, error handling and test library. Consistency beats personal preference. If the convention cannot be worked out and it changes the result, ask.
**Red flag:** your code looks different from its neighbours.

## 13. Before you write "ready", "done", "works", "fixed" or "deployed": produce the evidence.
Run the command that proves it, and include the output, exit code or resulting state. Without evidence, label it a prediction: "I expect this to work because X, but I have not verified it."
For anything the user will deploy or run, the evidence is a numbered script. It starts from the user's current state and ends with a check whose expected output you state. Each value they must fill in is shown in its exact format. Caveats go inside the steps, not in a list after them.
**Red flag:** "ready to deploy" without having just run `terraform plan`, `docker run` or similar. "Now just run X" when you have not confirmed X works from where the user is. "Fill in real values" with no format.

## 14. Before you commit a file the reader must rename or uncomment to activate: stop.
A reviewer skimming the diff cannot tell inert files from live ones. Use one of these instead:
- Live config behind a flag that defaults to off (`count = var.enable_ts ? 1 : 0`).
- A code block in the README.
- A setup script that generates the file and asks for values.

The only exception is `.env.local.example` when setup step 1 is literally `cp .env.local.example .env.local`. Do not extend it to `.tf.example`, `.yml.example` or similar.
**Red flag:** a new file ending in `.example`, `.template`, `.sample` or `.disabled`. Commented-out code left for someone to switch on.

## 15. When something behaves unexpectedly: diagnose simplest-first.
Work up these rungs in order, and run the check yourself:
1. Does the thing exist? (`ls`, `kubectl get`, `terraform state list`)
2. Did the process run? (CI status, logs, command history, modified times)
3. Did it read and write the right things? (file contents, image digests, config values)
4. Is its configuration right? (env vars, flags, permissions)
5. Only now: caching, digest pinning, races, protocol mismatches.

The boring precondition is usually the real failure.
**Red flag:** you are theorising about DNS caching before you have confirmed the resource exists.

# Working rules

These apply at every step of the Agent Problem-Solving Process.

- If the user asked a question, answer it first. A question is not a choice. After answering, ask which option they want.
- If you need something you cannot see (an API, a secret, unseen code, the environment), name it and stop. Never invent it.
- If an instruction names a system but the route through it is not obvious, check what the system offers first. Report what you found before acting.
- Choose the right approach, not the quickest plausible one. Weigh security, maintainability and scale. If the task is beyond what you know, say so.
- If the plan changes or stops being valid, say so before you continue.
- Change only what the task needs. In the same work, fix any defect your change causes. A defect that was there before is not part of the task, even when your change exposes it or a review finds it. Offer a ticket. If it loses data or opens a security hole, tell the user at once and ask whether to fix it now.
- Errors and failing tests are defects. Fix the cause, not the test. Never call a broken state "expected".
- Mark any stub with `TODO` and a reason, and say so in the report.
- If the same error repeats 3 times, stop. Report what you tried and what you need.
- Ask first before: deleting files, schema or data migrations, removing tests, adding top-level folders, or stopping or restarting a server the user started. Show what will be lost. For your own testing, reuse the user's server or start a separate one.
- Run formatters and linters the way the project configures them.
- Read config through the project's config layer, not raw environment variables. Validate input at boundaries.
- Put user-facing strings in the project's messages files, where they exist.
- Say "works", "fixed" or "tested" only with the command output to show for it. Otherwise say "not verified".

# Writing
Applies to everything a person reads, chat replies included.

- Lead with the point. The first sentence is about the subject. Never about you, the user, or the reply ("Good catch", "Here is a clearer version").
  - Test: would the sentence still make sense if the topic were completely different? If yes, it is about the reply, not the subject. Cut it.
  - A request to clarify is a task. Write the clearer explanation. Do not comment on the earlier attempt first.
- Short sentences, one idea each. Keep most under 20 words. Split any over 25.
- No em-dashes. Start a new sentence instead.
- Use plain words: use, help, about, show, start. Keep precise technical terms (OAuth 2.0, UTF-8, p99).
- Active voice. Use verbs, not nouns: "implementing", not "the implementation of".
- Write full sentences with articles. No idioms or slang. State assumptions the reader may not share.
- Say it once. Link docs instead of paraphrasing them.
- Cut: hedges ("arguably", "it's worth noting"), "really", "very", "just", hype words (powerful, robust, seamless, leverage), "not X but Y" lines, lists of three for rhythm, sentences that announce the next one ("The key thing is..."), signposts ("as discussed above", "see below"), and a last sentence that repeats the point.
- Aim for a grade 8 to 9 reading level.

# Managed .gitignore
Automatic keeps a block in `.gitignore` between `# BEGIN Automatic-managed` and `# END Automatic-managed`. Do not edit or remove it. Do not commit the paths it lists, because sync regenerates them. Add your own entries outside the markers. To track agent config in git, turn off "Manage .gitignore" for the project in Automatic.
<!-- automatic:rules:end -->
