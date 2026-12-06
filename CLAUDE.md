# Lumen: agent instructions

Lumen is the internal **context layer** for Literad and Nextrad. It holds what the company knows about itself: the handbook, the vendors it buys from, the projects it runs, the systems it builds, and its people. People use it in a web UI. Agents read and maintain it over MCP and a REST API.

Lumen is an internal tool. It is not part of the Literad product, and Literad's operators never see it.

## Current state

**The app scaffold is built (VEL-515), with the app shell (VEL-523), Google sign-in (VEL-518), workspaces (VEL-521), the audit log (VEL-519) and the handbook (VEL-533). The admin screens (VEL-522) are built and tested; a walk-through in a real browser is still to do.** It has a Hono server, Postgres with Drizzle migrations, pg-boss jobs, a React UI with a workspace switcher, and a health check. Sign-in is Better Auth with Google only, limited to invited addresses in `AUTH_ALLOWED_DOMAINS`. The code is in `src/server/auth/`. Workspaces, memberships, roles and workspace invitations run on Better Auth's organization plugin, behind Lumen's own `/v1/workspaces` routes ([ADR-0003](docs/adr/0003-workspaces-on-better-auth-organization-plugin.md)). Isolation is in `src/server/db/workspaceScope.ts`. Database rules on the workspace tables, including the trigger that keeps an owner, are mapped to refusals in `src/server/db/workspaceConstraints.ts`. Every security event writes an audit entry in the same transaction as its change, and the database keeps the log append-only ([ADR-0004](docs/adr/0004-append-only-audit-log-in-the-same-transaction.md)). The event registry is `src/server/audit/events.ts`. Platform admins and workspace owners read it at `GET /v1/audit` and `/audit`. The log stream carries ids only, never email addresses. A platform admin creates and renames workspaces, gives any account a role, invites addresses to sign in, and revokes and reinstates access through `/v1/admin` and `/admin` (`src/server/services/platformAdmin.ts`, [ADR-0005](docs/adr/0005-platform-admin-writes-outside-the-plugin-permission-model.md)). Anyone else gets 404 there. Some of those writes bypass the plugin's permission model, with the audit entry in the same transaction. Owners manage members and invitations in each workspace's Settings section; invitees accept or decline at `/invitations`. The UI calls the API through `src/web/api/`. Real Google sign-in is confirmed in a browser. API keys are built (VEL-542, [ADR-0015]): a key belongs to a person and acts for them in every workspace they are in, at the lower of its editor or viewer role and their role there. It reaches the record, link, tag, handbook and search routes, and `/mcp`. It stops when its person's access is revoked or their domain is no longer allowed. Rate limits are built (VEL-549, [ADR-0017](docs/adr/0017-in-memory-rate-limits-per-credential.md)): each API key and each signed-in person has a request limit and a tighter write limit per minute, counted in process memory in `src/server/rateLimit/`. Over a limit the answer is 429 with `Retry-After`, and the first refusal in each minute writes a `rate_limit.exceeded` audit entry. The MCP endpoint is built (VEL-543, [ADR-0016](docs/adr/0016-stateless-mcp-endpoint-with-bearer-tokens.md)): stateless Streamable HTTP at `/mcp`, with bearer tokens only, an Origin check and a `WWW-Authenticate` challenge on 401. OAuth for MCP clients is built and tested, not yet tried with Claude.ai (VEL-550, [ADR-0019](docs/adr/0019-oauth-for-mcp-on-the-better-auth-oauth-provider.md)): Lumen is its own authorisation server on `@better-auth/oauth-provider` and `@better-auth/cimd` 1.7.28, under `/v1/auth/oauth2/*`, with metadata at `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`. Access tokens are opaque, hashed, bound to `<base>/mcp` and accepted on `/mcp` only. A person approves a client at `/connect`, ticking workspaces and read or write (`lumen:read`, `lumen:write`, `offline_access`). Each approval is a **connection** (`oauth_connection`), bound to its tokens through the authorisation code; it acts as an `oauth_grant` actor at the lower of the person's role and the access ceiling, in the ticked workspaces only. Every authorisation passes the consent page. A client registers one redirect host. People list and revoke their connections at `/account/connected-apps`. The service is `src/server/services/oauthConnections.ts`, with routes in `src/server/routes/oauth.ts` and the plugin setup in `src/server/auth/oauthProviderPlugin.ts`. Tools are thin adapters in `src/server/mcp/` that call the services with a `Caller` on the `mcp` surface. The read tools are built (VEL-544): `workspaces_list`, `types_list`, `type_describe`, `records_list`, `record_get` and `record_history`, in `src/server/mcp/tools/`. Their descriptions and the `type` argument come from the type registry, and every type declares a `description`. A tool answers with compact JSON as text only, with no `structuredContent` or `outputSchema` (decision 83). `records_list` finds records by part of the title (`title`, also `title=` on the REST list) and by a tag's name (`tag`, `tagName=` on REST). The record service's `ownerNames` names owners for both record tools. A record id holding a NUL answers not found on every service call and route. Search is built (VEL-538, [ADR-0022](docs/adr/0022-postgres-full-text-search-behind-a-search-index.md)): a generated, weighted `search_vector` on `record` with a GIN index (migration 0030), the `SearchIndex` interface and its Postgres implementation in `src/server/search/`, and the service in `src/server/services/search.ts`. `GET /v1/search` and `GET /v1/search/suggest` search every workspace the caller reaches, or one, and the global MCP `search` tool takes a workspace id as `workspace`. Every query and snippet goes through `withinScope`. Only the first 50,000 characters of a body are indexed. Reads that return records select `recordColumns`, which leaves the vector out. The shell's search box offers suggestions as you type, and the search section in `src/web/search/` shows the results. Link history is built (VEL-581): `GET .../records/:id/link-changes`, the `record_link_history` tool and the History panel's "Link changes" show who made or removed each link from or to a record, from `record_link_change` (`src/server/services/linkHistory.ts`). The far end shows as on the Links panel, and a change from a source the caller cannot see hides its provenance. A tool with `scope: 'workspace'` gets `workspace_id` added and resolved by the wrapper (`src/server/mcp/mcpServer.ts`), for every credential. Claude Code connects with an API key. The write tools are built (VEL-545, [ADR-0018](docs/adr/0018-idempotency-keys-and-link-provenance.md)): `record_create`, `record_update`, `record_archive`, `link_create` and `link_delete`, each needing `change_summary` and `sources`. `record_create` needs an `idempotency_key`: kept per credential for 24 hours in `idempotency_key`, so a retry answers with the record already made; a job purges old keys. MCP writes check the exchange's abort signal just before commit; an aborted one rolls back and answers `cancelled` (`services/writeCancellation.ts`). Every link change writes an append-only `record_link_change` row with its provenance. Revision reads name the API key a change came through. `services/writeRoute.ts` is where proposals (VEL-569) and guardrails (VEL-548) will hook in. The record engine is built (VEL-526, [ADR-0006](docs/adr/0006-one-generic-records-table.md)): one `record` table, a type registry in `src/server/records/` and the service in `src/server/services/records.ts`, with optimistic concurrency on the revision and an audit entry for every write. The registry has the Project type (VEL-535), the Person type (VEL-537, [ADR-0007](docs/adr/0007-people-directory-in-company.md)), the Vendor type (VEL-534), the System type (VEL-536) and the Page type (VEL-533), in `src/server/records/`. A type can declare date fields its list sorts on (`sort=field:<key>`), a default sort and list columns ([ADR-0010](docs/adr/0010-type-declared-list-sorts-and-columns.md)); the vendor list opens soonest renewal first. A type can also hide statuses from its list (`hiddenStatuses`): Vendor hides `ended`, which the list shows with `includeHidden=true`, a status filter, or the UI's "Show ended" checkbox. A System links to its Projects with "Belongs to". It links to its hosting Vendor with "Hosted on". It links to Systems and Vendors with "Depends on". Its Projects are not enforced on create. It hides `retired` from its list. A field a type marks as a Person picker must name a current Person in Company. Persons live in the Company workspace only; any member of any workspace sees their names as owner candidates, and a Person's full record needs Company membership. The Person rules that read the database are in `src/server/services/records.ts`, with reads in `src/server/db/personReads.ts`. The record routes the screens need are in `src/server/routes/records.ts`: record types with the JSON Schema of their fields, owner candidates, a Person's page at `/v1/people/:id`, and list, read, create, update with `If-Match`, archive and restore under `/v1/workspaces/:slug/records`. A stale change answers 409 with the current record. OpenAPI and idempotency keys on REST are still to do (VEL-531). The generic record screens (VEL-532) are in `src/web/records/`: Vendors, Projects, Systems, People and the Handbook list, show, create and edit records with no type-specific code, from the types API. Links between records are built (VEL-528, [ADR-0008](docs/adr/0008-links-table-and-restricted-references.md)): a `record_link` table, kinds and labels declared per type pair in the registry, the service in `src/server/services/links.ts` and routes in `src/server/routes/links.ts`. Links may cross workspaces. A far end the caller cannot reach shows as a restricted record in its workspace, with nothing else except a current Person's name (decision 31); the scope module names that exception. Owners stay in `record.owner_id` and show as derived `owned_by` links. The record page has a Links panel. Tags are built (VEL-529, [ADR-0009](docs/adr/0009-tags-per-workspace-with-a-join-table.md)): each workspace has its own list in a `tag` table, joined to records by `record_tag` with composite keys, so a record only carries its own workspace's tags. The service is `src/server/services/tags.ts`, with routes in `src/server/routes/tags.ts`. Any member reads a workspace's tags; editors and owners manage them in Settings. A tag in use is archived, not deleted. Tags are part of the record envelope: they change through record create and update with `tagIds`, so revision, `If-Match` and `record.updated` apply, and lists filter by one tag. `make seed` adds the starter tags. A type can declare statuses only editors see (`editorOnlyStatuses`, [ADR-0011](docs/adr/0011-statuses-only-editors-see.md)): Page keeps `draft` from viewers. The rule lives in `withinScope` on `record`, so a viewer never reads such a record through any path; a scope loaded without the registry's statuses refuses to read records. Pages form a per-workspace tree in a `page_tree` table with fractional sort keys ([ADR-0012](docs/adr/0012-handbook-tree-in-its-own-table.md)). A Page is placed on create (`parentId`); moves go through `POST /v1/workspaces/:slug/handbook/:id/move` with `If-Match`, and `GET .../handbook` reads the tree. The service is `src/server/services/handbook.ts`, with placement in `services/pagePlacement.ts`. The Handbook section opens on the tree screen in `src/web/handbook/`, with drag and drop (dnd-kit) and keyboard buttons. Every record change keeps a revision (VEL-527, [ADR-0013](docs/adr/0013-revisions-as-full-copies.md)): a `record_revision` table holds a full copy of the record after each write, with the actor, surface, an optional summary and sources, written in the same transaction by `src/server/db/revisionWrites.ts`. Create, update, archive, restore, revert and the handbook move each make exactly one. The database refuses changes to revisions, and a hard delete takes them with the record. A write from MCP must carry a summary and at least one source (`provenance_required`, `src/server/records/provenance.ts`). History reads are in `src/server/services/revisionHistory.ts` and `src/server/db/revisionReads.ts`; a viewer does not see revisions made while a record was a draft, and is told how many are hidden. A revert restores an earlier revision's content as a new revision, through the update checks, and leaves archive state, links and tree place alone. Routes: `GET .../records/:id/revisions`, `GET .../revisions/:n` and `POST .../records/:id/revert` with `If-Match`. The record page has a History panel with compare and revert. A platform admin can remove the content of one revision (VEL-578, ADR-0021). The revision keeps its metadata, the content is cleared for every reader, and the audit entry holds ids and a reason only. A revert to a removed revision is refused. The guard is a trigger, so the application role can set its key until the role split (VEL-511). Pasted images are a placeholder (VEL-530).

- What is built, and what to work on next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md). Read it first.
- The full plan, with every decision so far: [`docs/plans/plan.md`](docs/plans/plan.md). Only items in its §12 "Decided" table are decided. Everything else is a proposal.
- Decisions with lasting architectural weight: [`docs/adr/`](docs/adr/index.md).

## Rules that never bend

- **Lumen never holds patient data, secrets, credentials or HR data.** Not in records, seed data, test fixtures, docs or commits. HR data lives in Xero. A record may say *where* a secret lives ("in the hosting dashboard for service X"), never the secret. An API key's secret is never stored, only its hash (ADR-0014), and a hash is not the credential.
- **Don't read or print `.env` files.** Use `.env.example` for reference once it exists.
- **The UI and agents use the same API.** No UI-only endpoints and no MCP-only behaviour. REST, MCP and the UI all call one service layer, which knows nothing about HTTP.
- **Every workspace-owned row carries a workspace id**, and the data-access layer scopes every query in one place. A record in a workspace the caller can't reach answers "not found".
- **Don't invent a vendor's behaviour.** Better Auth, Kelpie Cloud, the hosting provider and every other outside system: say what you verified, what you read in their docs, and what you assumed. Mark each.
- **Don't write an inference into the docs as a decision.** Mark it as a proposal or an assumption to confirm, or ask.
- **Kelpie owns external people and companies.** Lumen links to Kelpie records and keeps only a small cached snapshot. It never copies them.

## Domain terms (do not invent others)

| Term | Meaning |
|---|---|
| **Workspace** | The data boundary. Every record belongs to exactly one. Three to start: **Company**, **Nextrad**, **Literad** |
| **Platform account** | A login, shared across workspaces. Signs in with Google Workspace. Not the same as a Person |
| **Platform admin** | Creates workspaces and invites accounts |
| **Workspace role** | Owner, editor or viewer, per workspace |
| **Record** | Any item of content. Every record has the same envelope (title, owner, status, tags, body, typed fields, review date, revision) |
| **Type** | What kind of record: Page, Vendor, Project, System, Person. Compliance types come later. Declared in code in the type registry |
| **Page** | A handbook page. Pages nest into the handbook tree |
| **Vendor** | A system or service provider we buy from or outsource to |
| **Project** | Something we run or operate |
| **System** | Something we build and deploy for a Project |
| **Person** | One of our internal people. Lives in the Company workspace. Owners are always Persons |
| **Tag** | An area of the business (HR, IT, Software engineering, …) used to group records. Each workspace has its own list. Called a capability before VEL-529 |
| **Link** | A named relation between two records. Links may cross workspaces. An owner shows as a derived `owned_by` link |
| **Revision** | One saved change to a record, with actor, surface, change summary and sources |
| **Proposal** | An agent's change held for a person's approval (later phase) |
| **Kelpie reference** | A pointer from a Lumen record to a Kelpie record, with a cached snapshot |
| **Contracting entity** | Literad or Nextrad. They are separate legal entities. There is no parent entity |
| **Surface** | Where a change came from: UI, API, MCP, or CLI for `make` commands. A CLI change has the actor **operator**, with no account |
| **Connection** | One approval of an MCP client by a person on the consent page: the ticked workspaces and read or write access. Shown as a **connected app**. Its tokens act as an **OAuth grant**, for that person only. Each approval is its own connection |

## Stack

Built means the scaffold uses it. The stack is still a proposal in the plan's §12, not a recorded decision.

| Layer | Choice | State |
|---|---|---|
| Language | TypeScript 7 on Node 24 or later. Node runs the `.ts` files directly (type stripping), so only erasable TypeScript is allowed | Built |
| Server | Hono on `@hono/node-server` | Built |
| Database | PostgreSQL 18 (Docker locally) with Drizzle and the postgres.js driver | Built |
| Jobs | pg-boss, in a separate worker process | Built |
| UI | React, Vite, React Router, Tailwind, shadcn/ui on Radix. Design tokens in `src/web/styles.css`, kit in `src/web/components/ui/`. Markdown through react-markdown, with raw HTML never rendered. Drag and drop in the handbook tree through `@dnd-kit/core` | Built |
| Tests | Vitest. Server tests against real Postgres in Docker. UI tests in jsdom with Testing Library | Built |
| Lint | oxlint. No formatter | Built |
| Auth | Better Auth, pinned at exactly 1.7.28 (VEL-513 still open). Google sign-in only, mounted at `/v1/auth`. The organization plugin holds workspaces, with its HTTP paths disabled (ADR-0003). The API key plugin hashes and checks API keys, with its HTTP paths disabled (ADR-0014). `@better-auth/oauth-provider` and `@better-auth/cimd`, pinned at exactly 1.7.28, make Lumen an OAuth 2.1 authorisation server for MCP clients, with opaque access tokens and no JWT plugin; every plugin path except authorize, token, register and revoke is closed (ADR-0019). `patch-package`, a runtime dependency, patches the OAuth provider in `postinstall` so refresh token reuse ends only that token's connection. The install fails if the patch no longer applies or the version changes. `--ignore-scripts` skips the patch silently, so never install with it (VEL-582, ADR-0019 decision 22; the deploy rule belongs to VEL-511) | Built for sign-in, workspaces, API keys and OAuth for MCP. Claude.ai not yet tried (VEL-550) |
| MCP | Official TypeScript MCP SDK v2 (`@modelcontextprotocol/server`, pinned at exactly 2.4.0), stateless Streamable HTTP at `/mcp`, bearer tokens only | Built for the endpoint and the read and write tools, with API keys (VEL-543 to VEL-545) and OAuth access tokens (VEL-550) |
| Hosting | Pending the region decision (VEL-511) | Not built |

## Commands

Run `make help` for the full list. Docker must be running.

| Command | Does |
|---|---|
| `make setup` | Installs dependencies, copies `.env.example` to `.env` if missing, starts Postgres, runs migrations. Run once after cloning |
| `make dev` | Starts Postgres, migrates, then runs the API and the Vite dev server. Open the address Vite prints |
| `make test` | Starts Postgres, then runs Vitest. Fails without a test database; it never skips |
| `make typecheck` | `tsc` for the server and for the UI |
| `make lint` | oxlint |
| `make worker` | Runs the background job worker. It runs the `idempotency.purge` job every hour, which deletes idempotency keys older than 24 hours, the `oauth.client_purge` job daily at 03:41, which deletes OAuth clients older than 30 days that no connection names, and the `oauth.refresh_replay_purge` job every minute, which clears the OAuth plugin's encrypted copy of a rotated refresh answer 60 seconds after its 30-second replay window has passed |
| `make migrate` | Applies core's Drizzle migrations, then the instance's from `src/instance/server/db/migrations/`, each recorded in its own table, then installs pg-boss's schema. Safe to re-run |
| `make invite EMAIL=...` | Invites an address to sign in, like "Invite to sign in" on `/admin`. Refuses an address outside `AUTH_ALLOWED_DOMAINS`. Inviting again changes nothing. Also `npm run invite -- <email>` |
| `make seed` | Creates the Company, Nextrad and Literad workspaces, and their starter tags, if they are missing. Safe to re-run. A starter tag is matched by name, so a renamed one is created again. Also `npm run seed` |
| `make admin EMAIL=...` | Makes an existing account a platform admin. Gives no workspace access by itself. Also `npm run admin -- <email>` |
| `make member EMAIL=... WORKSPACE=... ROLE=... [CHANGE=yes]` | Gives an existing account a role (owner, editor or viewer) in a workspace, by slug. Changes an existing role only with `CHANGE=yes`. A workspace with members always keeps an owner. Also `npm run member -- <email> <workspace> <role> [--change-role]` |
| `make revoke EMAIL=...` | Marks an address's invitation revoked and ends its sessions, like "Revoke" on `/admin`. Inviting it again is refused until `make reinstate`. Never delete the invitation row instead. Also `npm run revoke -- <email>` |
| `make reinstate EMAIL=...` | Clears a revocation. The person gets back the workspace roles they had. Also `npm run reinstate -- <email>` |
| `make db-generate` | Generates a core migration from `src/server/db/schema/` |
| `make db-generate-instance` | Generates an instance migration from `src/instance/server/db/schema.ts` into `src/instance/server/db/migrations/`. Instances add types, not tables, so most never need it. See docs/customisation/server.md |
| `make build` | Builds the UI into `dist/web`. The server serves it when it exists |

Postgres has no fixed host port. `make up` reads the port Docker assigned and writes `DATABASE_URL` and `TEST_DATABASE_URL` into `.env.local`, which overrides `.env`. Read configuration through `src/server/config.ts`. Nothing else reads `process.env`. Better Auth also reads some variables itself. `parseServerConfig` refuses to start when one that would override Lumen's settings is set: `BETTER_AUTH_SECRETS`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT`. It still reads `NODE_ENV` and `TEST`. `src/server/auth/createAuth.ts` sets the settings those change explicitly (secure cookies, origin checks, rate limiting), so they no longer change behaviour Lumen relies on. It reads `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` only as fallbacks, and Lumen always passes both. `parseMemberToolConfig`, for `make member`, refuses the same variables.

## Repository layout

```
lumen/
├── AGENTS.md          # This file
├── CLAUDE.md          # Imports AGENTS.md
├── README.md
├── Makefile           # The commands above
├── docker-compose.yml # Local Postgres only
├── patches/           # patch-package patches to pinned dependencies, applied by `postinstall`. Redo or drop one when its package is upgraded
├── src/
│   ├── server/
│   │   ├── config.ts      # Parses the environment. The only reader of process.env
│   │   ├── app.ts         # createApp(deps): the Hono app
│   │   ├── server.ts      # Web service entry point
│   │   ├── worker.ts      # Job worker entry point
│   │   ├── workspaceRole.ts # The one check on a workspace role: owner, editor or viewer
│   │   ├── audit/         # The audit event registry and the one function that writes an entry
│   │   ├── rateLimit/     # Per-credential request and write limits, and the 429 answer
│   │   ├── records/       # The record type registry and its types, list sorts, classification scale, slug and review-date rules
│   ├── auth/          # Better Auth setup, the sign-in policy, invitations, the workspace plugin, the OAuth provider plugin for MCP clients, `make invite`, `make admin`, `make member`
│   │   ├── search/        # The `SearchIndex` interface, its Postgres implementation, the suggestion prefix query and snippet segments
│   │   ├── services/      # Behaviour. Knows nothing about HTTP. REST, MCP and the UI share it. Records, links, tags and the handbook each have a service; `revisionHistory.ts` reads a record's history for the record service; `idempotency.ts`, `writeCancellation.ts` and `writeRoute.ts` hold the write rules VEL-545 added
│   │   ├── routes/        # Thin HTTP adapters over services/
│   │   ├── mcp/           # The MCP endpoint at /mcp: bearer auth, the challenge, the tool registry, the workspace_id argument, and tools/ (thin adapters over services/: the workspace, read, search and write tools)
│   │   ├── db/            # Connection, schema barrel, migrations, workspace scope, workspace, record, revision, link, link change, idempotency key, tag and page tree reads and writes, `make seed`
│   │   ├── jobs/          # pg-boss queue and job definitions, such as the idempotency key and OAuth client purges
│   │   └── testing/       # Test database, logger, sign-in and workspace helpers
│   └── web/               # React UI, built by Vite. `records/` holds the generic record screens, the Links panel and the History panel with its compare view; `records/recordSections.ts` maps a rail section to its type; `workspace/TagsPanel.tsx` is the Settings panel for tags; `handbook/` holds the handbook tree screen, the parent picker and the breadcrumb; `connect/` holds the OAuth consent page and Connected apps; `search/` holds the search box and the results page
└── docs/
    ├── index.md       # Start of the docs
    ├── context/       # What Lumen is, and its domain terms
    ├── architecture/  # How it is (to be) built
    ├── adr/           # Architectural decision records
    └── plans/         # The plan and the state tracker
```

Ask before adding a new top-level directory.

## Work tracking

- Linear workspace **velvet-tiger**, team **Velvet-tiger** (key `VEL`), project **Lumen** (`P-VEL-8`), milestones L0 to L4.
- Name the Linear issue in every commit message and pull request title, for example `VEL-515: Scaffold the app`.
- Issues moved from the Literad workspace (team `LIT`) in December 2026. Each old `LIT-n` is now `VEL-(n+506)`. Older text in the SQL migrations and the patches still uses `LIT-n`; read it with that mapping.
- Issues cite the plan as `docs/lumen/plan.md`. That is the plan's old path. It means [`docs/plans/plan.md`](docs/plans/plan.md) here. Section numbers are unchanged.

## Keeping the docs true

- When work lands, update [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md) in the same change. Tick an item only when the code exists and is tested.
- When a decision is made, move it to the plan's §12 "Decided" table. If it shapes the architecture, also write an ADR from [`docs/adr/template.md`](docs/adr/template.md).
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
