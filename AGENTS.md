# Lumen: agent instructions

Lumen is the internal **context layer** for Literad and Nextrad. It holds what the company knows about itself: the handbook, the vendors it buys from, the projects it runs, the systems it builds, and its people. People use it in a web UI. Agents read and maintain it over MCP and a REST API.

Lumen is an internal tool. It is not part of the Literad product, and Literad's operators never see it.

## Current state

**The app scaffold is built (VEL-515), with the app shell (VEL-523), Google sign-in (VEL-518), workspaces (VEL-521), the audit log (VEL-519) and the handbook (VEL-533). The admin screens (VEL-522) are built and tested; a walk-through in a real browser is still to do.** It has a Hono server, Postgres with Drizzle migrations, pg-boss jobs, a React UI with a workspace switcher, and a health check. Sign-in is Better Auth with Google only, limited to invited addresses in `AUTH_ALLOWED_DOMAINS`. The code is in `src/server/auth/`. Workspaces, memberships, roles and workspace invitations run on Better Auth's organization plugin, behind Lumen's own `/v1/workspaces` routes ([ADR-0003](docs/adr/0003-workspaces-on-better-auth-organization-plugin.md)). Isolation is in `src/server/db/workspaceScope.ts`. Database rules on the workspace tables, including the trigger that keeps an owner, are mapped to refusals in `src/server/db/workspaceConstraints.ts`. Every security event writes an audit entry in the same transaction as its change, and the database keeps the log append-only ([ADR-0004](docs/adr/0004-append-only-audit-log-in-the-same-transaction.md)). The event registry is `src/server/audit/events.ts`. Platform admins and workspace owners read it at `GET /v1/audit` and `/audit`. The log stream carries ids only, never email addresses. The first platform admin comes from `make bootstrap` or the `BOOTSTRAP_ADMIN_EMAIL` setting (VEL-652, [ADR-0030](docs/adr/0030-first-platform-admin-through-a-pending-grant-on-the-invitation.md)): both mark the address's sign-in invitation with a pending admin grant (`invitation.pending_admin_grant`), and its next sign-in applies it once, in `src/server/auth/bootstrapAdmin.ts`. The setting works only while no platform admin has ever been granted, by `platform_admin` or the audit log. A platform admin creates and renames workspaces, gives any account a role, invites addresses to sign in, and revokes and reinstates access through `/v1/admin` and `/admin` (`src/server/services/platformAdmin.ts`, [ADR-0005](docs/adr/0005-platform-admin-writes-outside-the-plugin-permission-model.md)). Anyone else gets 404 there. Some of those writes bypass the plugin's permission model, with the audit entry in the same transaction. Owners manage members and invitations in each workspace's Settings section; invitees accept or decline at `/invitations`. The UI calls the API through `src/web/api/`. The rail comes from the server (VEL-586): `GET /v1/sections` serves the sections in `src/instance/server/sections.ts`, built by `src/server/services/sections.ts`. No section names a home workspace: People lists the Persons of the workspace being viewed (VEL-711). The web loads it once after sign-in in `src/web/shell/SectionsRoot.tsx` and keeps no list of its own. An instance's own tables, if it has any, go in `src/instance/server/db/` (VEL-589): `make migrate` applies core's migrations first, then the instance's, recorded in `drizzle.__drizzle_instance_migrations`, and refuses a folder whose older migration would be skipped. Core tests run against a neutral fixture instance (VEL-588). In the `server` Vitest project, imports of `src/instance/server/` load `src/server/testing/fixtureInstance/` instead. Scripts a test starts get the same redirect through `FIXTURE_INSTANCE_NODE_ARGUMENTS`. The instance's own tests run in the `instance` project against the real files. The contract types and parsers are core, in `src/server/instance/`. Real Google sign-in is confirmed in a browser. API keys are built (VEL-542, [ADR-0015]): a key belongs to a person and acts for them in every workspace they are in, at the lower of its editor or viewer role and their role there. It reaches the record, link, tag, handbook and search routes, the rail sections, and `/mcp`. It stops when its person's access is revoked or their domain is no longer allowed. Rate limits are built (VEL-549, [ADR-0017](docs/adr/0017-in-memory-rate-limits-per-credential.md)): each API key and each signed-in person has a request limit and a tighter write limit per minute, counted in process memory in `src/server/rateLimit/`. Over a limit the answer is 429 with `Retry-After`, and the first refusal in each minute writes a `rate_limit.exceeded` audit entry. The MCP endpoint is built (VEL-543, [ADR-0016](docs/adr/0016-stateless-mcp-endpoint-with-bearer-tokens.md)): stateless Streamable HTTP at `/mcp`, with bearer tokens only, an Origin check and a `WWW-Authenticate` challenge on 401. OAuth for MCP clients is built and tested, not yet tried with Claude.ai (VEL-550, [ADR-0019](docs/adr/0019-oauth-for-mcp-on-the-better-auth-oauth-provider.md)): Lumen is its own authorisation server on `@better-auth/oauth-provider` and `@better-auth/cimd` 1.7.28, under `/v1/auth/oauth2/*`, with metadata at `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`. Access tokens are opaque, hashed, bound to `<base>/mcp` and accepted on `/mcp` only. A person approves a client at `/connect`, ticking workspaces and read or write (`lumen:read`, `lumen:write`, `offline_access`). Each approval is a **connection** (`oauth_connection`), bound to its tokens through the authorisation code; it acts as an `oauth_grant` actor at the lower of the person's role and the access ceiling, in the ticked workspaces only. Every authorisation passes the consent page. A client registers one redirect host. People list and revoke their connections at `/account/connected-apps`. The service is `src/server/services/oauthConnections.ts`, with routes in `src/server/routes/oauth.ts` and the plugin setup in `src/server/auth/oauthProviderPlugin.ts`. Tools are thin adapters in `src/server/mcp/` that call the services with a `Caller` on the `mcp` surface. The read tools are built (VEL-544): `workspaces_list`, `types_list`, `type_describe`, `records_list`, `record_get` and `record_history`, in `src/server/mcp/tools/`. Their descriptions and the `type` argument come from the type registry, and every type declares a `description`. A tool answers with compact JSON as text only, with no `structuredContent` or `outputSchema` (decision 83). `records_list` finds records by part of the title (`title`, also `title=` on the REST list) and by a tag's name (`tag`, `tagName=` on REST). The record service's `ownerNames` names owners for both record tools. A record id holding a NUL answers not found on every service call and route. Search is built (VEL-538, [ADR-0022](docs/adr/0022-postgres-full-text-search-behind-a-search-index.md)): a generated, weighted `search_vector` on `record` with a GIN index (migration 0030), the `SearchIndex` interface and its Postgres implementation in `src/server/search/`, and the service in `src/server/services/search.ts`. `GET /v1/search` and `GET /v1/search/suggest` search every workspace the caller reaches, or one, and the global MCP `search` tool takes a workspace id as `workspace`. Every query and snippet goes through `withinScope`. Only the first 50,000 characters of a body are indexed. Reads that return records select `recordColumns`, which leaves the vector out. The shell's search box offers suggestions as you type, and the search section in `src/web/search/` shows the results. Link history is built (VEL-581): `GET .../records/:id/link-changes`, the `record_link_history` tool and the History panel's "Link changes" show who made or removed each link from or to a record, from `record_link_change` (`src/server/services/linkHistory.ts`). The far end shows as on the Links panel, and a change from a source the caller cannot see hides its provenance. A tool with `scope: 'workspace'` gets `workspace_id` added and resolved by the wrapper (`src/server/mcp/mcpServer.ts`), for every credential. Claude Code connects with an API key. The write tools are built (VEL-545, [ADR-0018](docs/adr/0018-idempotency-keys-and-link-provenance.md)): `record_create`, `record_update`, `record_archive`, `link_create` and `link_delete`, each needing `change_summary` and `sources`. `record_create` needs an `idempotency_key`: kept per credential for 24 hours in `idempotency_key`, so a retry answers with the record already made; a job purges old keys. MCP writes check the exchange's abort signal just before commit; an aborted one rolls back and answers `cancelled` (`services/writeCancellation.ts`). Every link change writes an append-only `record_link_change` row with its provenance. Revision reads name the API key a change came through. `services/writeRoute.ts` is where proposals (VEL-569) and guardrails (VEL-548) will hook in. The record engine is built (VEL-526, [ADR-0006](docs/adr/0006-one-generic-records-table.md)): one `record` table, a type registry in `src/server/records/` and the service in `src/server/services/records.ts`, with optimistic concurrency on the revision and an audit entry for every write. The registry has the Project type (VEL-535), the Person type (VEL-537, [ADR-0007](docs/adr/0007-people-directory-in-company.md)), the Vendor type (VEL-534), the Contract type (VEL-608), the System type (VEL-536) and the Page type (VEL-533), in `src/server/records/`. A type can declare date fields its list sorts on (`sort=field:<key>`), a default sort and list columns ([ADR-0010](docs/adr/0010-type-declared-list-sorts-and-columns.md)); the vendor list opens soonest renewal first. A type can also hide statuses from its list (`hiddenStatuses`): Vendor hides `ended`, which the list shows with `includeHidden=true`, a status filter, or the UI's "Show ended" checkbox. A System links to its Projects with "Belongs to". It links to its hosting Vendor with "Hosted on". It links to Systems and Vendors with "Depends on". Its Projects are not enforced on create. It hides `retired` from its list. A Contract links to its Vendor with "For", and to one Vendor only: a link kind may declare `single`, and a second link of that kind is refused `link_limit_reached` (ADR-0008). It holds one contracting entity and opens soonest renewal first. Persons are ordinary workspace-scoped records (VEL-711, [ADR-0031](docs/adr/0031-person-is-an-ordinary-workspace-scoped-type.md), superseding ADR-0007): a Person lives in any workspace and follows its scope. An owner, a manager and every field a type marks as a Person picker must name a current Person in the record's own workspace. Work email is unique within a workspace (migration 0039). Person writes lock the Person's own workspace row (`src/server/db/personWrites.ts`). The Person rules that read the database are in `src/server/services/records.ts`, with reads in `src/server/db/personReads.ts`. The record routes the screens need are in `src/server/routes/records.ts`: record types with the JSON Schema of their fields, owner candidates per workspace at `/v1/workspaces/:slug/owner-candidates`, a Person's page at `/v1/people/:id` (in any workspace the caller reaches), and list, read, create, update with `If-Match`, archive and restore under `/v1/workspaces/:slug/records`. A stale change answers 409 with the current record. OpenAPI and idempotency keys on REST are still to do (VEL-531). The generic record screens (VEL-532) are in `src/web/records/`: Vendors, Projects, Systems, People and the Handbook list, show, create and edit records with no type-specific code, from the types API. Links between records are built (VEL-528, [ADR-0008](docs/adr/0008-links-table-and-restricted-references.md)): a `record_link` table, kinds and labels declared per type pair in the registry, the service in `src/server/services/links.ts` and routes in `src/server/routes/links.ts`. Links may cross workspaces. A far end the caller cannot reach shows as a restricted record in its workspace, with nothing else, Persons included (ADR-0031). Owners stay in `record.owner_id` and show as derived `owned_by` links. The record page has a Links panel. Tags are built (VEL-529, [ADR-0009](docs/adr/0009-tags-per-workspace-with-a-join-table.md)): each workspace has its own list in a `tag` table, joined to records by `record_tag` with composite keys, so a record only carries its own workspace's tags. The service is `src/server/services/tags.ts`, with routes in `src/server/routes/tags.ts`. Any member reads a workspace's tags; editors and owners manage them in Settings. A tag in use is archived, not deleted. Tags are part of the record envelope: they change through record create and update with `tagIds`, so revision, `If-Match` and `record.updated` apply, and lists filter by one tag. `make seed` adds the starter tags. A type can declare statuses only editors see (`editorOnlyStatuses`, [ADR-0011](docs/adr/0011-statuses-only-editors-see.md)): Page keeps `draft` from viewers. The rule lives in `withinScope` on `record`, so a viewer never reads such a record through any path; a scope loaded without the registry's statuses refuses to read records. Pages form a per-workspace tree in a `page_tree` table with fractional sort keys ([ADR-0012](docs/adr/0012-handbook-tree-in-its-own-table.md)). A Page is placed on create (`parentId`); moves go through `POST /v1/workspaces/:slug/handbook/:id/move` with `If-Match`, and `GET .../handbook` reads the tree. The service is `src/server/services/handbook.ts`, with placement in `services/pagePlacement.ts`. The Handbook section opens on its first page, with the page tree in the sidebar (VEL-715, `src/web/handbook/HandbookNav.tsx`, through the shell's `sidebar` slot). The full tree, with drag and drop (dnd-kit) and keyboard buttons, is the Arrange screen at `?view=arrange` in `src/web/handbook/`. Every record change keeps a revision (VEL-527, [ADR-0013](docs/adr/0013-revisions-as-full-copies.md)): a `record_revision` table holds a full copy of the record after each write, with the actor, surface, an optional summary and sources, written in the same transaction by `src/server/db/revisionWrites.ts`. Create, update, archive, restore, revert and the handbook move each make exactly one. The database refuses changes to revisions, and a hard delete takes them with the record. A write from MCP must carry a summary and at least one source (`provenance_required`, `src/server/records/provenance.ts`). History reads are in `src/server/services/revisionHistory.ts` and `src/server/db/revisionReads.ts`; a viewer does not see revisions made while a record was a draft, and is told how many are hidden. A revert restores an earlier revision's content as a new revision, through the update checks, and leaves archive state, links and tree place alone. Routes: `GET .../records/:id/revisions`, `GET .../revisions/:n` and `POST .../records/:id/revert` with `If-Match`. The record page has a History panel with compare and revert. A platform admin can remove the content of one revision (VEL-578, ADR-0021). The revision keeps its metadata, the content is cleared for every reader, and the audit entry holds ids and a reason only. A revert to a removed revision is refused. The guard is a trigger, so the application role can set its key until the role split (VEL-511). Attachments are built (VEL-530, [ADR-0023](docs/adr/0023-attachments-through-lumen-on-an-s3-interface.md)): files on a record live in S3-compatible storage behind the `ObjectStore` interface in `src/server/storage/`, with metadata in the workspace-owned `attachment` table (migration 0031). The service is `src/server/services/attachments.ts`, with routes in `src/server/routes/attachments.ts` under `.../records/:id/attachments`. Lumen serves every file itself with the record's permissions: anyone who can see the record downloads, editors and owners upload and remove, and an archived record's files do not change. Only PNG, JPEG, GIF and WebP open inline; every other file downloads as `application/octet-stream`. Upload and remove write `attachment.uploaded` and `attachment.deleted` in the same transaction as the row, with ids, size and type, never the file name. A Person takes no files: the registry's `acceptsAttachments` is false there, and an upload is refused `attachments_not_accepted`. An upload is buffered in memory, at most 100 MiB. The route checks the record and role before reading the body, takes at most 4 uploads at once and 2 per credential (429 `uploads_busy`, `too_many_uploads`), and cancels a body not read in 60 seconds (408 `upload_timeout`). Attachments are not in revisions. The `attachment.orphan_sweep` job deletes objects no row names. `record_get` lists attachment metadata; no MCP tool reads or adds a file. The record page has an Attachments panel, and pasting or dropping an image into a saved record's body uploads it. The body loads only images attached to the record being shown. The storage provider waits on D4 (VEL-511); local development uses SeaweedFS. A workspace owner connects the workspace to Kelpie Cloud (VEL-556, ADR-0024). Lumen seals the workspace's Kelpie key under `SECRET_ENCRYPTION_KEY` and checks it with four read-only calls. The key needs `read:objects`, `members:read` and `pipeline_stages:read`. The routes are in `src/server/routes/kelpieConnections.ts`, the service in `src/server/services/kelpieConnections.ts`, and the owner's panel in `src/web/workspace/KelpiePanel.tsx`. Contracting entities are a managed list (VEL-601, [ADR-0025](docs/adr/0025-contracting-entities-as-a-managed-list.md)): an organisation-wide `contracting_entity` table, read by anyone at `GET /v1/contracting-entities` and the `contracting_entities_list` tool, and changed by a platform admin under `/v1/admin/contracting-entities` and on `/admin`. A Vendor's `contractingEntities` and a policy Page's `appliesTo` are lists of keys whose items are marked `x-lumen-contracting-entity`, and a Contract's `contractingEntity` is one key with the same mark; the registry allows the mark only on those two shapes at the top level; a key new to a record must name a current entry (`src/server/services/contractingEntities.ts`). The compliance types are built (VEL-567, decisions 122 to 133, [compliance design](docs/architecture/compliance-design.md)): Framework, Obligation, Control and Evidence in `src/server/records/`, with rail sections in both instances. A type may declare `checkRecord`, a rule on its next status and fields together, run on create, update and revert with today's date, and `reviewIntervalField`, an integer field whose months set a new record's review date. The coverage view judges each obligation of a Framework for one contracting entity on an as-at date. The pure rules are in `src/server/compliance/coverage.ts` and the service in `src/server/services/coverage.ts`. The route is `GET /v1/workspaces/:slug/records/:id/coverage` and the MCP tool is `framework_coverage`. An obligation the caller cannot reach is counted on the framework and stops readiness. A control the caller cannot reach is counted on each obligation it addresses, and decides the state (Cannot confirm) only when no visible relevant control exists. A Framework's page links to the screen in `src/web/compliance/`, which downloads a CSV built in the browser. Kelpie references are built and tested (VEL-557, [ADR-0026](docs/adr/0026-external-references-as-cached-snapshots-behind-providers.md)) as generic **external references** behind **providers**. Providers are in `src/server/externalRefs/`; Kelpie is the only one, reading `GET /v1/<collection>/:id` with the workspace's sealed key. A type declares the references it takes in `externalRefs`; the instance gives Vendor Kelpie companies and Project Kelpie deals, opportunities and partnerships. The `external_ref` table keeps a small snapshot, so lists and record pages never call Kelpie. Adding or removing one takes `If-Match` and makes a revision and an audit entry; revisions keep references in `record_revision.external_refs`, and a revert leaves them alone. A refresh updates the snapshot, and clears the gone mark when the item is found again. An item Kelpie no longer has is marked gone, not removed. The service is `src/server/services/externalRefs.ts`, the routes `src/server/routes/externalRefs.ts`, and the panel `src/web/records/ExternalRefsPanel.tsx`. The MCP tools for references are built (VEL-564): `record_get` returns them, `external_ref_add` and `external_ref_remove` change them, and `lumen_guide` explains them, in `src/server/mcp/tools/`. A live check against Kelpie is still to do. The Kelpie picker is built and tested (VEL-558, decisions 139 to 145): a provider may declare `searchable` and give a `search`, and the Kelpie provider searches `GET /v1/search` for one collection. `GET .../external-refs/search?provider=&objectType=&q=` needs editor or owner on an active record, takes 2 to 200 characters, gives at most 10 results, marks those the record already points at, and stores nothing. Each Lumen workspace may make 120 Kelpie searches a minute, and each person at most 40 of them, whatever credentials they use, counted in memory in `src/server/kelpie/searchBudget.ts`; over either, or on Kelpie's own 429, the answer is 424 `external_unavailable` with reason `rate_limited`. A provider that searches must also read ids (`parseAddress`), because a picked result is added by its id. The panel finds an item by name in `src/web/records/ExternalRefPicker.tsx`, with its behaviour in `useExternalRefPicker.ts` and the search in `useExternalSearch.ts`, links to the Kelpie collection list to create a missing item, and keeps the paste field behind a toggle. Record layouts are built (VEL-649, [ADR-0029](docs/adr/0029-type-declared-layouts-for-the-record-page-and-form.md)): a type may declare a `layout` of sections, each with an optional heading, one to three columns of item ids and optional width shares. The format and its checks are in `src/server/records/recordLayout.ts`. The registry refuses a layout that leaves out, repeats or invents an item, so a new field fails start-up until its type's layout places it. A type with no layout gets the default single column. The types route always serves a layout; `type_describe` leaves it out. One renderer, `src/web/records/RecordLayoutView.tsx`, draws the record page and the form from the same layout, and `panelHeadings.tsx` sets a panel's heading level. This instance's layouts are in `src/instance/server/layouts.ts`. Kelpie webhooks are built and tested, not yet checked live (VEL-562, [ADR-0028](docs/adr/0028-kelpie-webhooks-signed-deliveries-queued-to-the-worker.md)): a working check claims the registration with a conditional update, then registers one Lumen webhook in the Kelpie workspace, which needs `webhooks:write`, and seals its secret. Every working check confirms the held webhook is still in Kelpie at Lumen's address and its secret opens, and registers again when not. A changed key or address, or a disconnect, deletes it with the old key. `POST /v1/kelpie/webhooks/:workspaceId` takes no session or key: the signature over the raw body is the credential. It checks Kelpie's time window and workspace, records the delivery in `kelpie_webhook_delivery` and queues `kelpie.webhook_refresh` in the same transaction, through `src/server/jobs/jobSender.ts`, and answers 202. A repeat queues nothing. The job calls `refreshItem` in the external reference service, which refreshes or marks gone every reference to the item in that workspace from one read, with no caller. The route is `src/server/routes/kelpieWebhooks.ts`, the service `src/server/services/kelpieWebhooks.ts`, and the signature rules `src/server/kelpie/webhookSignature.ts`. The web service starts pg-boss with maintenance off, to send that job. A reference shows its item's stage (VEL-560, ADR-0026 "Stage"): a snapshot keeps a `status`, which for a Kelpie deal, opportunity or partnership is its pipeline stage label, read once per fetch from `GET /v1/pipeline_stages/:id` (migration 0035). A failed stage read fails the whole fetch, so a refresh never wipes a known stage. The status is not kept in revisions, and the panel shows it as a badge after the name. A Person matches a Kelpie member by work email (VEL-561, decisions 158 to 163). The match is worked out live and never stored. The rule is in `src/server/kelpie/memberMatch.ts`, and `src/server/services/kelpieMembers.ts` reads and briefly holds each connection's members. The Person page's `kelpie` block shows the match in the Person's own workspace's connection only, and only to owners of that workspace (VEL-711). The page's `hasAccount` counts only accounts that are members of the Person's workspace. Owners see that workspace's unmatched people at `GET /v1/workspaces/:slug/kelpie/member-matches` and in the Kelpie Cloud panel.

- What is built, and what to work on next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md). Read it first.
- The full plan, with every decision so far: [`docs/plans/plan.md`](docs/plans/plan.md). Only items in its §12 "Decided" table are decided. Everything else is a proposal.
- Decisions with lasting architectural weight: [`docs/adr/`](docs/adr/index.md).

## Rules that never bend

- **Lumen never holds patient data, secrets, credentials or HR data.** Not in records, seed data, test fixtures, docs or commits. HR data lives in Xero. A record may say *where* a secret lives ("in the hosting dashboard for service X"), never the secret. An API key's secret is never stored, only its hash (ADR-0014), and a hash is not the credential. One exception: a secret Lumen must send again is stored sealed with AES-256-GCM, and only where an ADR names it. The Kelpie Cloud workspace key is the first (ADR-0024), and each Kelpie webhook's signing secret the second (ADR-0028). Its value never goes into a log, an answer or a fixture.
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
| **Provider** | The code that knows one outside system for external references: its object types, how to fetch a snapshot, and how to read a pasted id or address. Kelpie is the only provider |
| **Kelpie reference** | An external reference whose provider is Kelpie. It points at a Kelpie company, deal, opportunity or partnership |
| **Contracting entity** | Literad or Nextrad. They are separate legal entities. There is no parent entity. A managed list a platform admin keeps (ADR-0025) |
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
| Object storage | S3-compatible, through `@aws-sdk/client-s3` behind `ObjectStore` (ADR-0023). SeaweedFS 4.56 in Docker locally. The hosted provider waits on D4 (VEL-511) | Built for attachments, against SeaweedFS only |
| Hosting | Pending the region decision (VEL-511) | Not built |
| Secrets | AES-256-GCM through `node:crypto`, under the 32-byte key in `SECRET_ENCRYPTION_KEY`. Seals the Kelpie workspace key (ADR-0024) and the Kelpie webhook secret (ADR-0028) | Built for the Kelpie connection (VEL-556) |

## Commands

Run `make help` for the full list. Docker must be running.

| Command | Does |
|---|---|
| `make setup` | Installs dependencies, copies `.env.example` to `.env` if missing, writes a new `SECRET_ENCRYPTION_KEY` into `.env` when its value is empty, starts Postgres and the SeaweedFS object store, runs migrations. Run once after cloning |
| `make dev` | Starts Postgres and the object store, migrates, then runs the API on a free port and the Vite dev server on `WEB_PORT`. Open the address Vite prints |
| `make test` | Starts Postgres and the object store, then runs Vitest. Fails without a test database or the test bucket; it never skips |
| `make typecheck` | `tsc` for the server and for the UI |
| `make lint` | oxlint |
| `make worker` | Runs the background job worker. It runs the `attachment.orphan_sweep` job daily at 04:23 UTC, which deletes attachment objects no row names once they are an hour old, the `idempotency.purge` job every hour, which deletes idempotency keys older than 24 hours, the `oauth.client_purge` job daily at 03:41, which deletes OAuth clients older than 30 days that no connection names, and the `oauth.refresh_replay_purge` job every minute, which clears the OAuth plugin's encrypted copy of a rotated refresh answer 60 seconds after its 30-second replay window has passed. It also runs `kelpie.webhook_refresh` for each Kelpie webhook delivery, which refreshes the references to the item and retries only when Kelpie's limit, a server error or the network stopped it, and the `kelpie.webhook_delivery_purge` job every hour at 47 minutes past, which deletes webhook delivery rows older than an hour. The worker needs `SECRET_ENCRYPTION_KEY` |
| `make migrate` | Applies core's Drizzle migrations, then the instance's from `src/instance/server/db/migrations/`, each recorded in its own table, then installs pg-boss's schema. Safe to re-run |
| `make invite EMAIL=...` | Invites an address to sign in, like "Invite to sign in" on `/admin`. Refuses an address outside `AUTH_ALLOWED_DOMAINS`. Inviting again changes nothing. Also `npm run invite -- <email>` |
| `make seed` | Creates the Company, Nextrad and Literad workspaces, their starter tags and the starter contracting entities, if they are missing. Then converts any Vendor or policy Page still holding a single contracting entity value to a list of keys, with an operator revision. Safe to re-run. A starter tag is matched by name, so a renamed one is created again. A starter contracting entity is matched by key and never renamed. An old value the instance's legacy map does not name, or a mapped key with no entry, stops the seed before any record is converted. Also `npm run seed` |
| `make admin EMAIL=...` | Makes an existing account a platform admin. Gives no workspace access by itself. Also `npm run admin -- <email>` |
| `make bootstrap EMAIL=...` | Makes the first platform admin. Invites the address and grants platform admin, at once if the account exists, or else at its first sign-in. Refuses what `make invite` refuses. Safe to re-run. Also `npm run bootstrap -- <email>`. On a server with no shell, set `BOOTSTRAP_ADMIN_EMAIL` instead |
| `make member EMAIL=... WORKSPACE=... ROLE=... [CHANGE=yes]` | Gives an existing account a role (owner, editor or viewer) in a workspace, by slug. Changes an existing role only with `CHANGE=yes`. A workspace with members always keeps an owner. Also `npm run member -- <email> <workspace> <role> [--change-role]` |
| `make revoke EMAIL=...` | Marks an address's invitation revoked and ends its sessions, like "Revoke" on `/admin`. Inviting it again is refused until `make reinstate`. Never delete the invitation row instead. Also `npm run revoke -- <email>` |
| `make reinstate EMAIL=...` | Clears a revocation. The person gets back the workspace roles they had. Also `npm run reinstate -- <email>` |
| `make db-generate` | Generates a core migration from `src/server/db/schema/` |
| `make db-generate-instance` | Generates an instance migration from `src/instance/server/db/schema.ts` into `src/instance/server/db/migrations/`. Instances add types, not tables, so most never need it. See docs/customisation/server.md |
| `make build` | Builds the UI into `dist/web`. The server serves it when it exists |

Postgres and the object store have no fixed host port. `make up` reads the ports Docker assigned and writes `DATABASE_URL`, `TEST_DATABASE_URL` and the `S3_*` settings, with the emulator's development keys and `S3_TEST_BUCKET`, into `.env.local`, which overrides `.env`. Read configuration through `src/server/config.ts`. Nothing else reads `process.env`. `BOOTSTRAP_ADMIN_EMAIL` is optional; the API refuses to start if it is set to an address outside `AUTH_ALLOWED_DOMAINS`. The API also refuses to start without `SECRET_ENCRYPTION_KEY`, which must be 32 random bytes in base64. Better Auth also reads some variables itself. `parseServerConfig` refuses to start when one that would override Lumen's settings is set: `BETTER_AUTH_SECRETS`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT`. It still reads `NODE_ENV` and `TEST`. `src/server/auth/createAuth.ts` sets the settings those change explicitly (secure cookies, origin checks, rate limiting), so they no longer change behaviour Lumen relies on. It reads `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` only as fallbacks, and Lumen always passes both. `parseMemberToolConfig`, for `make member`, refuses the same variables.

## Repository layout

```
lumen/
├── AGENTS.md          # This file
├── CLAUDE.md          # Imports AGENTS.md
├── README.md
├── Makefile           # The commands above
├── docker-compose.yml # Local Postgres and SeaweedFS, the S3-compatible store for attachments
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
│   │   ├── records/       # The record type registry and its types, list sorts, classification scale, slug and review-date rules, and `recordLayout.ts`, the page and form layout format and its checks (ADR-0029)
│   │   ├── compliance/    # The pure coverage rules for a Framework (VEL-567)
│   │   ├── crypto/        # Sealing a secret Lumen must send again, with AES-256-GCM (ADR-0024)
│   │   ├── kelpie/        # The Kelpie Cloud client, its address rules and its failure messages (VEL-556), `searchBudget.ts`, the Kelpie searches each workspace and person may make a minute (VEL-558), and `webhookSignature.ts`, the pure signature, body and time window rules for a webhook delivery (VEL-562)
│   │   ├── externalRefs/  # External reference providers and their registry; the Kelpie provider (VEL-557, ADR-0026)
│   ├── auth/          # Better Auth setup, the sign-in policy, invitations, the workspace plugin, the OAuth provider plugin for MCP clients, `make invite`, `make admin`, `make member`
│   │   ├── storage/       # The `ObjectStore` interface for attachment bytes, its S3 implementation and a memory one for tests
│   │   ├── search/        # The `SearchIndex` interface, its Postgres implementation, the suggestion prefix query and snippet segments
│   │   ├── services/      # Behaviour. Knows nothing about HTTP. REST, MCP and the UI share it. Records, links, tags, attachments and the handbook each have a service; `revisionHistory.ts` reads a record's history for the record service; `idempotency.ts`, `writeCancellation.ts` and `writeRoute.ts` hold the write rules VEL-545 added
│   │   ├── routes/        # Thin HTTP adapters over services/
│   │   ├── mcp/           # The MCP endpoint at /mcp: bearer auth, the challenge, the tool registry, the workspace_id argument, and tools/ (thin adapters over services/: the workspace, read, search and write tools)
│   │   ├── db/            # Connection, schema barrel, migrations, workspace scope, workspace, record, revision, link, link change, idempotency key, tag, attachment and page tree reads and writes, `make seed`
│   │   ├── jobs/          # pg-boss queue and job definitions, such as the idempotency key and OAuth client purges, the attachment orphan sweep and the Kelpie webhook refresh and purge; `jobSender.ts` queues a job inside a caller's transaction
│   │   ├── instance/      # The instance contract: its types, parsers, schema rules and section icon names. The files in src/instance/ hold only the values
│   │   └── testing/       # Test database, logger, sign-in and workspace helpers. `fixtureInstance/` is the neutral instance core tests run against
│   ├── instance/          # This instance's own choices (ADR-0020). `brand.ts` holds the name and colours, `BrandMark.tsx` the mark. `server/settings.ts` holds the seeded workspaces, the starter tags, and the starter contracting entities with the map from old values; `server/recordTypes.ts` the record types; `server/layouts.ts` each type's page and form layout; `server/sections.ts` the rail, which `/v1/sections` serves; `server/instance.ts` gathers the server's three parts; `server/db/` holds the instance's own tables and their migrations, which run after core's (none yet). Core reads it and never names a brand, workspace, entity or tag. See docs/customisation/
│   └── web/               # React UI, built by Vite. `records/` holds the generic record screens, drawn from each type's layout by `RecordLayoutView.tsx`, with panel heading levels in `panelHeadings.tsx`, the Links panel, the External references panel with its picker (`ExternalRefPicker.tsx`, `useExternalRefPicker.ts`, `useExternalSearch.ts`), the Attachments panel and the History panel with its compare view; `records/recordSections.ts` holds the record screen paths; `shell/sections.ts` holds the rail the server serves, with lookups by slug, role and record type; `workspace/TagsPanel.tsx` is the Settings panel for tags; `handbook/` holds the sidebar page tree, the landing, the Arrange screen, the parent picker and the breadcrumb; `connect/` holds the OAuth consent page and Connected apps; `search/` holds the search box and the results page; `compliance/` holds the coverage screen and its CSV
└── docs/
    ├── index.md       # Start of the docs
    ├── context/       # What Lumen is, and its domain terms
    ├── architecture/  # How it is (to be) built
    ├── adr/           # Architectural decision records
    ├── plans/         # The plan and the state tracker
    └── customisation/ # How an instance changes its brand and other choices without editing core code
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
If you can spawn subagents, use the subagent-coding-workflow skill. If you cannot, do the work yourself, run the same reviews afterwards, and state in your final report that the reviews were self-reviews.

Pay attention to the subagent-coding-workflow's Scope rules for spawning agents.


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
- Change only what the task needs. In the same work, fix any defect of the same kind, any defect your change causes or exposes, and any review finding. Note unrelated defects and offer a ticket.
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

# Thinking-effort recommendations. 

When laying out next steps — in a plan or in ordinary conversation — classify them and flag where the effort level should differ from the current one. Trigger only when three or more steps are in view and at least one differs; otherwise say nothing. Recommend down for mechanical steps (running a script and reporting output, bulk edits following an already-decided pattern, file moves, regenerating derived artefacts, session-end checklists) and up for steps involving judgement about correctness, client-facing prose, or edits to a source-of-truth record. Name the step, the level, and the reason in a clause. If a step classified as mechanical turns out to need judgement, stop and say so rather than continuing at the lower effort. Recommend a model change only when the difference is large enough to matter on its own — effort is the default lever.

# Automatic-managed .gitignore

This project ignores the agent configuration that Automatic generates.

Automatic writes the instruction files and agent config directories in this
project. It also keeps a managed block in `.gitignore` that lists those paths.
The block is bounded by these markers:

```
# BEGIN Automatic-managed
...
# END Automatic-managed
```

Follow these rules:

1. Do not commit the ignored files. They are generated. Automatic rewrites them
   on every sync, so committing them causes churn and merge conflicts.
2. Do not edit inside the managed block. Automatic regenerates it on each sync.
   Any manual change between the markers is lost.
3. Do not remove the managed block to force these files into version control. If
   the team wants to share agent config through git, turn off "Manage .gitignore"
   for this project in Automatic instead. That removes the block cleanly.
4. Add your own ignore entries outside the markers. Automatic never touches the
   rest of the file.
<!-- automatic:rules:end -->
