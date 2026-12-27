---
title: Lumen plan
description: What Lumen is, its information model, surfaces, phases, and every decision so far.
status: draft
updated: 2026-12-28
type: Plan
---

# Lumen: plan

Draft v0.5, 2026-11-28. Moved here from `docs/lumen/plan.md` in the Literad working folder (the folder that holds this repository on the maintainer's machine). Section numbers are unchanged, so Linear issues that cite "`docs/lumen/plan.md` §N" mean §N of this file. Only the app scaffold (VEL-515) is built. Only the items in §12 "Decided" are decided. Everything else is a proposal.

## 1. What Lumen is

Lumen is the **context layer** for Literad and Nextrad. It holds what the company knows about itself: its handbook, the vendors it buys from, the projects it runs, the systems it builds, and its people. Humans read and edit it in a web UI. Agents read and edit it over MCP and a REST API.

Lumen is an internal tool. It is not part of the Literad product, and Literad's operators never see it. Keep the two apart:

| | Lumen | Literad |
|---|---|---|
| Who uses it | Our staff and our agents | Operators, clients, radiologists, vendor staff |
| What it holds | Company knowledge | Teleradiology operations data |
| Example | "Adva is a vendor. Owner is X. Renewal is in March." | "Adva connector instance for operator Nextrad" |
| Compliance | Our own obligations as a company | The obligation register Literad keeps for each jurisdiction (Literad design §9, in the Literad working folder) |

**Lumen never holds patient data**, clinical captures, credentials or secrets. It may say *where* a secret lives (for example "in the Render dashboard for service X"), never the secret itself.

### Boundary with Kelpie

Kelpie (`~/working/velvet-tiger/kelpie`) is our CRM. It owns **external** relationships: people outside the company, companies, enquiries, deals, partnerships. Lumen owns **internal** knowledge. Lumen links to Kelpie records. It does not copy them (§8).

Kelpie also has a handbook, aimed at sales (product, voice, ICP, how we sell). **Lumen's handbook is canonical** (decided). If Kelpie's handbook pages are kept for sales agents, they summarise and link to Lumen rather than restate it.

HR data (pay, leave, employment records) lives in **Xero**, not in Lumen (decided).

## 2. Goals and non-goals

**Goals**

1. Structured records (vendors, projects, systems, people) and unstructured pages (handbook) in one place, linked to each other.
2. Workspaces that split data, with platform-wide user accounts and per-workspace roles.
3. A clean, fast UI that non-technical staff will actually use.
4. MCP and REST as first-class surfaces, with API keys for machines and OAuth 2.1 for user-delegated agents.
5. Built for agents twice over: agents maintain the **content**, and agents build and maintain the **code** (§9).
6. Hosted on the internet, probably Render (§10).

**Non-goals for v1**

- A general wiki or document editor with real-time co-editing.
- HR records (pay, leave, performance). Those stay in Xero. The People type holds directory facts only.
- External contacts. Those are Kelpie's.
- User-defined record types in the UI. Types are defined in code in v1 (§5.1).
- Running agents inside Lumen. Agents run elsewhere and connect in.

## 3. Users and roles

### Accounts

One **platform account** per person, shared across all workspaces. An account is a login. It is not the same thing as a **Person record** (§5.3), which is a directory entry. A Person record may link to an account. An account may exist with no Person record (for example a contractor with viewer access).

Sign-in is with **Google Workspace** (decided). Sign-up is by invitation only, with no public registration. Proposal: only invited addresses can sign in, and only from the company's Google domain or domains. Google enforces MFA and offboarding, so Lumen keeps no passwords. The platform admin also has a break-glass sign-in (decided): one passkey on one account, for when Google is unavailable. Every use is written to the audit log.

About 5 users at first (decided). Size the hosting for that, not for growth.

### Workspaces

A **workspace** is the data boundary. Every record belongs to exactly one workspace. A user sees a workspace only if they are a member of it.

Three workspaces to start (decided):

| Workspace | Holds (proposal) |
|---|---|
| **Company** | What both entities share: the general handbook, shared vendors (Google Workspace, Xero, Render), and policies that apply to both. Persons may live in any workspace (decision 176, ADR-0031) |
| **Nextrad** | The teleradiology business: its operations handbook, its vendors (Adva, Kailo Hub), its projects |
| **Literad** | The platform: its projects, systems, engineering handbook, and vendors used only to build or run it |

Records can link across workspaces (decided, §5.4).

Literad and Nextrad are **separate legal entities** (decided). Each is its own APP entity under the Privacy Act, with its own privacy policy and its own vendor contracts. Proposals that follow:

- Every Vendor records its **contracting entities**, one or more of Literad and Nextrad, whichever workspace it sits in. A shared vendor in Company can have a contract with each.
- Policies record which entity or entities they apply to.
- The entities are a managed list that a platform admin keeps on `/admin`, not values fixed in code (decision 133, ADR-0025).
- The APP 8 and breach views in §5.6 can be filtered by entity.
- The Company workspace is not a legal entity. It is a shared space. There is no parent or holding entity (decided), so every shared contract (Google Workspace, Xero and so on) is held by Literad, Nextrad or both, and the contracting entities field names each.

### Roles

| Level | Role | Can |
|---|---|---|
| Platform | **Platform admin** | Create workspaces, invite accounts, assign workspace owners, see the audit log for everything |
| Platform | **Member** | Sign in. Nothing else on its own |
| Workspace | **Owner** | Everything in the workspace, including members, API keys, integrations, deletion |
| Workspace | **Editor** | Create, edit and archive records. Approve proposals (§9.1) |
| Workspace | **Viewer** | Read records and search |

Machine principals:

- **API key.** Owned by a workspace, not a user. Has a role (editor or viewer) and optional scopes. For CI jobs, scheduled agents and scripts.
- **OAuth grant.** A user approves an MCP client for one or more workspaces. The client acts as that user, limited by the user's role in each workspace and the scopes they granted.

## 4. Information model overview

```
Workspace
  ├─ Tag               (per-workspace list: HR, IT, Software engineering, Finance, …)
  ├─ Page              (handbook, nested, markdown)
  ├─ Vendor            ─┐
  ├─ Project            │  structured records
  ├─ System             │  (typed fields + markdown body)
  ├─ Person             │
  └─ Framework,        ─┘
     Obligation, Control, Evidence (compliance, L4)
       │
       └─ Link         (typed relation between any two records)
           Revision    (every change, with actor and source)
           Attachment  (files)
           External reference  (pointer to an item in an outside system, through a provider such as Kelpie)
```

Every record, whatever its type, has the same envelope: id, workspace, type, title, slug, status, owner (a Person), tags, markdown body, typed fields, classification, review date, revision number, timestamps. Types differ only in their typed fields and their allowed links.

## 5. Record types

### 5.1 How types work (decided: decision 21, ADR-0006)

One `records` table with a `type` column, a `fields` JSONB column, and a markdown `body`. Each type has a Zod schema in code that validates `fields` on every write. Types are versioned in code, and adding a type is a code change plus a migration of nothing.

Why this shape:

- Compliance types follow in L4 (§5.3), and more will follow them. Adding one should not need a new table, new routes and new MCP tools each time.
- Agents get one set of tools (`record_create`, `record_update`, …) that work for every type, and discover each type's fields at run time (`type_describe`).
- Search, revisions, links, review dates and permissions are written once.

The cost is weaker database-level integrity on typed fields. Mitigations: Zod validation on every write, generated columns or expression indexes for fields we filter on (renewal date, status, owner), and links in a real table with foreign keys rather than ids inside JSON.

The alternative was a table per type. It is simpler to query and stricter, and it suits a small, fixed set of types. D3 chose the generic table (decision 21, ADR-0006).

### 5.2 Tags (built: VEL-529, decisions 32 to 41, ADR-0009)

Tags are the areas of the business a record belongs to: HR, IT, Software engineering, Finance, Legal, Clinical operations, Sales and marketing, and so on. They were called capabilities until VEL-529 (decision 32). They are used across every type. The handbook is browsed by tag.

- **Each workspace has its own list** (decision 33). Any member reads it. Editors and owners add, rename, archive, restore and delete tags, in the workspace's Settings or through `/v1/workspaces/:slug/tags`. Names are unique in a workspace, ignoring case.
- **A starter list** is seeded by `make seed` in Company, Nextrad and Literad: HR, IT, Software engineering, Finance, Legal, Clinical operations, Sales and marketing (decision 34).
- **Flat in v1.** A parent can be added later by migration.
- **A tag in use is archived, not deleted** (decision 35). An archived tag leaves the pickers and stays on the records that have it. Only an unused tag can be deleted.
- **Tags are part of the record envelope** (decision 38). A record has up to 20 (decision 41), from its own workspace's list. They change through record create and update, so a change of tags makes a revision, needs `If-Match` and is audited as `record.updated`. A tag being added must not be archived; one the record has may stay.
- **A record list filters by one tag at a time** (decision 36).
- **A tag rename needs no `If-Match`** (decision 37). The record envelope keeps it.
- **Audit entries for tags hold ids only**, never names (decision 40).
- **Names are visible text.** A name is normalised to NFC, every space character becomes a plain space, and runs of spaces become one. It may hold no control or format character, no line or paragraph separator, and no default-ignorable character (such as a zero-width space, a text-direction override, a combining grapheme joiner, the Hangul filler or a variation selector), no private-use character, and no Braille blank. So two names that differ only in hidden characters or spacing are the same tag. Letters that look alike across scripts, such as Cyrillic "Н" for Latin "H", are not caught.
- **A workspace has at most 500 tags**, archived ones included. A rename to the name a tag already has changes nothing.

### 5.3 Types in v1

Fields marked * are required. "Person" means a link to a Person record.

**Page** (handbook). Built (VEL-533, decisions 50 to 55). Pages can be in any workspace. Each workspace has its own handbook tree.

| Field | Notes |
|---|---|
| title*, body* | Markdown. The body must hold more than white space |
| parent | Another current Page in the same workspace, or none for the top. Gives the handbook its tree. Kept in its own table (decision 50, ADR-0012). Set on create; changed only by a move |
| tags | Up to 20 |
| owner* | Person accountable for keeping it right (decision 52) |
| status | draft, published. Archiving the record stands in for "archived" (decision 51). A draft is seen by editors and owners only (decision 53, ADR-0011) |
| review by | Date. Drives the review queue (§9.1). 12 months by default, a proposal to confirm |
| classification* | The shared scale (§5.6), chosen by the caller |
| kind | Optional: policy, procedure, guide, reference. Policies may need approval for agent edits (§9.1) |
| applies to | One or more contracting entities from the managed list, none twice (ADR-0025). Required for a policy, refused for any other kind |

A Page links to other Pages ("Related pages" both ways) and is "About" Projects, Systems and Vendors, which show it as "Handbook pages" (decision 54). A System's "Runbooks" links point at Pages. Links in the markdown body work as on any record.

The Handbook section opens on the tree. Editors and owners move a page by dragging it, or with buttons for up, down, indent and outdent (decision 55). A move names the page's revision and makes a new one, with a `page.moved` audit entry. A page cannot go under itself, under an archived page, or move while archived. An archived page's current children show at the top of the tree, marked as having an archived parent. A page that is still a parent cannot be hard-deleted. A tag filter shows the pages with that tag as a flat list by title. The list view stays at `?view=list`.

**Vendor**: a system or service provider we buy from or outsource to. Built (VEL-534, decisions 42 to 45). Vendors can be in any workspace. The contracting entity is a field, apart from the workspace.

| Field | Notes |
|---|---|
| name*, url | |
| owner* | Person who manages the relationship |
| contracting entities* | One or more from the managed list, none twice, such as Literad and Nextrad. Each is a separate legal entity (ADR-0025) |
| tags | Which areas use it |
| category | SaaS, infrastructure, professional services, clinical software, … |
| what we use it for | Short text |
| status | evaluating, active, ending, ended |
| contract | Start date, end date, term in whole months, auto-renews (yes/no), notice period in whole days, renewal date*, value, currency (a three-letter code), billing frequency (monthly, quarterly, annually, one-off, usage-based), payment method (text, never card details: text holding what looks like a card number, 13 to 19 digits with spaces, dots, dashes, underscores or slashes between them, is refused). The renewal date is required on every vendor, an evaluated one included (decision 42) |
| data handled | None, internal, personal information, health information. Feeds compliance (§5.6). It is the record's classification, so it is not a separate field |
| data location | Countries or regions where the vendor stores or accesses our data. Needed for APP 8 |
| due diligence | Status (not started, in review, approved, approved with conditions, rejected), risk rating (low, medium, high), last reviewed, next review, reviewer (Person). The next review is the record's review date (decision 43), every 12 months by default. Certifications held (ISO 27001, SOC 2, other) with expiry dates. DPA signed (yes/no, date). Breach notification terms. Sub-processors (text or links) |
| documents | Attachments: contract, DPA, SOC 2 report, quotes. Attached to the record, not fields (VEL-530, §5.5) |
| Kelpie company | An external reference with provider `kelpie` to the vendor's Company in Kelpie (VEL-557, ADR-0026). Contacts come from Kelpie Positions (§8) |

Category is one of SaaS, infrastructure, professional services, clinical software or other. The vendor list opens soonest renewal first and shows the contracting entity and renewal date (decision 44). Ended vendors are left out of the list unless the person ticks "Show ended" or filters on that status (decision 46). The renewal date and the earliest certification expiry are indexed for the needs-attention view (VEL-539).

Examples from this workspace: Adva, Kailo Hub, Render, the payout provider.

**Project**: something we run or operate.

| Field | Notes |
|---|---|
| name*, owner* | |
| status | idea, active, paused, retired |
| summary | One paragraph |
| documentation | Markdown body plus links (repo docs, design docs, Linear projects) |
| tags | |
| links | Systems it uses, Vendors it depends on, People on it |

Examples: Literad, Nextrad operations, Job board, Lumen itself.

**System**: something we build and deploy for a Project. Built (VEL-536, decisions 47 to 49). Systems can be in any workspace.

| Field | Notes |
|---|---|
| name*, owner* | The owner makes the systems list the asset register (§5.6) |
| projects* | One or more Projects, as "Belongs to" links. Not enforced on create (decision 47) |
| kind | Optional: service, web app, worker, database, integration, library |
| status | planned, building, live, deprecated, retired |
| locations | List of: environment* (prod, staging, dev, a proposal to confirm), region, URL, repository URL. The hosting provider is a "Hosted on" link to a Vendor (decision 48) |
| stack | Languages and frameworks |
| data classification | Same scale as Vendor "data handled". It is the record's classification, chosen by the caller |
| personal information | What kinds it holds, if any, and the retention rule. Two text fields |
| access | Who grants access (a Person picker) and how (for example "Google group X"). Never credentials. Nothing checks the text for a pasted secret |
| backups | Where, how often, and when a restore was last tested (a date the list can sort on) |
| dependencies | "Depends on" links to other Systems and to Vendors |
| runbooks | "Runbooks" links to Pages (VEL-533) |

Fields are flat, with titles naming their group, because the generic form shows no nested objects. Two records have at most one link of each kind, so a Vendor that hosts several environments is one "Hosted on" link, its note naming them, such as "prod, staging". Web addresses on every type refuse sign-in details, such as `https://user:token@host`. A System's Projects are required by this plan, but a link can only be made once the record exists, so create does not check them. A System with no "Belongs to" link is a gap for the needs-attention view (VEL-539). Retired systems are left out of the list unless the person ticks "Show retired" or filters on that status (decision 49). The list opens on the last update and shows the kind. The review interval is 12 months, a proposal to confirm.

Examples: `ravana-server`, the Literad back office, the Adva connector, Lumen.

**Person**: one of our internal people.

| Field | Notes |
|---|---|
| name*, email* | Work email. Used to match a platform account and a Kelpie user |
| title, team | |
| tags | What they can be asked about: tags from their workspace's list, on the envelope (decision 39) |
| manager | Person |
| employment | Employee, contractor, advisor |
| start date, end date | |
| location, timezone | |
| account | Optional link to a platform account |

No pay, leave, performance, health, home address or emergency contacts. Those belong in Xero (decided). A Person lives in any workspace and follows that workspace's scope, like any record. A record's owner, and every Person field such as a manager or a Vendor's reviewer, must be a current Person in the same workspace. Work email is unique within a workspace (decisions 176 to 179, ADR-0031, VEL-711).

**Compliance**. Designed (VEL-566, decisions 122 to 132), built in L4 (VEL-567). The full design is [`../architecture/compliance-design.md`](../../../../docs/architecture/compliance-design.md). In short:

- Four core types. **Framework**: a law, standard or set of rules. **Obligation**: one thing a framework requires, linked to it with "Part of". **Control**: what we do, linked to obligations with "Addresses". **Evidence**: proof, linked to controls with "Supports", with a collection date and its own expiry date.
- Each Framework, Obligation and Control lists the contracting entities it applies to.
- Controls are "Implemented by" Pages, Systems and Vendors. Evidence is "Taken from" them.
- A coverage view for each Framework and contracting entity shows each obligation as met, expiring soon, expired, missing evidence, not in place, a gap, or not applicable, with an overall verdict and an as-at date.
- Core names no law or standard. Each instance creates its Frameworks. This instance's are the Privacy Act and APPs, vendor due diligence, ISO 27001 and contracts (VEL-568).
- Clinical credentialing (AHPRA and similar) is out of scope for Lumen. It belongs in Literad (decided).

### 5.4 Links

A `record_link` table (built, VEL-528, ADR-0008): from record, to record, link kind, optional note of up to 500 characters. Foreign keys hold both ends. Kinds are declared per type pair in the type registry, by the source type, with a label for each end (for example Person "Works on" Project, and Project "People on it"). Links are shown on both ends. Owners stay in `record.owner_id` and show as derived `owned_by` links, so "everything Alex owns" is one query (decision 27).

**Cross-workspace links are allowed** (decided). For example, a Nextrad Project can use a Literad System. A record's owner is a Person in its own workspace (decision 177). Rules (decided, decision 30):

- Creating a link needs edit rights on the source record's workspace and at least view rights on the target's. A target the caller cannot reach answers "not found", like one that does not exist.
- A user who cannot see the far end of a link sees it as "restricted record in workspace X": the workspace only. Its id, title, status, archive state and fields stay hidden. Its type is not sent, but the link's kind and label can hint at it (ADR-0008). A link's note and id belong to its source, so both are hidden when the source is restricted. A Person is no exception: a Person in a workspace the reader cannot reach shows as a plain restricted record (decision 178, ADR-0031).
- A link to or from a record the caller cannot see in a workspace they reach, such as a draft page (decision 53, ADR-0011), is left out of their link lists entirely, both ways and on a Person's owner links, and is not counted towards the list's limit. Only ends in workspaces the caller cannot reach show as restricted.
- Search and MCP results never include records from a workspace the credential cannot reach. They return the link as a bare restricted reference. (Search and MCP are not built yet.)
- Archiving a record keeps its links, both ways, and marks them as pointing at an archived record to anyone who can see it. An archived record gains and loses no links until it is restored. The one exception: an editor of the source may remove a link whose target is in a workspace they cannot reach, since refusing would tell them the target is archived.
- A hard delete removes every link that touches the record, and its audit entry counts them (decision 29).
- Adding or removing a link does not change either record's revision.

### 5.5 Attachments

Files on a record (contracts, diagrams, exports). Stored in S3-compatible object storage, not on a Render disk. Size limit, virus scan later. Text is extracted from PDFs for search in a later phase.

Built in VEL-530 (decisions 111 to 118, ADR-0023). Lumen serves every file itself with the record's permissions; the bucket stays private. Anyone who can see a record downloads its files; editors and owners add and remove them. Images pasted into a saved record's body are stored the same way. Still to do: the storage provider (with D4), a virus scan (VEL-574) and PDF text for search (VEL-573).

### 5.6 Compliance readiness

No compliance programme is under way yet. Lumen should still be built so that one can start without rework (decided). The frameworks to keep in mind are:

- the Privacy Act 1988 and the Australian Privacy Principles (APPs)
- vendor due diligence
- ISO/IEC 27001:2022.

Each requirement below shapes something in L0 to L2. Control numbers are ISO 27001:2022 Annex A. Check them against the standard before anyone relies on them.

| Requirement | Framework | What Lumen does about it, and when |
|---|---|---|
| Know which vendors receive personal information, and in which countries | APP 8 (cross-border disclosure), APP 1 | Vendor "data handled" and "data location". A saved view lists every overseas recipient of personal information. L1 |
| Keep personal information secure, and destroy or de-identify it when no longer needed | APP 11 | System "personal information" with a retention rule. L1 |
| Know what to check in a data breach | Notifiable Data Breaches scheme | Vendors and Systems that hold personal information list in one view. A breach-response runbook is a Page. Vendor breach-notification terms are recorded. L1 |
| A privacy policy that is kept up to date | APP 1 | A Page of kind "policy", with owner, review date and approval. L1, with approval in L4 |
| Vendor due diligence before onboarding, and periodic review | Vendor DD, A.5.19 to A.5.22 | Vendor "due diligence" fields, a review date, and certification expiries in the needs-attention view. Attachments for questionnaires and reports. L1 |
| An inventory of information assets and their owners | A.5.9, A.5.2 | Systems and Vendors are the register. Owner is required on both. L1 |
| Information classification | A.5.12 | One classification scale shared by Vendors, Systems and Pages. L1 |
| Policies approved, communicated and reviewed | A.5.1, clause 7.5 | Page kind "policy", review dates, revisions. Approval needed for agent edits (D5). L1 to L4 |
| Documented operating procedures | A.5.37 | Runbooks as Pages, linked from Systems. L1 |
| Access control and periodic access review | A.5.15, A.5.18 | Workspace roles. An export of members, roles, API keys and OAuth grants, with last use, for a quarterly review. L0 and L2 |
| Logging | A.8.15 | The audit log covers sign-ins, membership changes, key and grant changes, and every record write. It is append-only and kept for 7 years (decided). Built in L0 (VEL-519, ADR-0004). Retention rule: an entry may be deleted only once it is more than 7 years old. The database refuses any earlier delete and every change. A scheduled clean-up job deletes older entries; it is not needed until the first entries reach 7 years, in 2033 |
| Controlled change to documented information | Clause 7.5 | Revisions with actor, summary and sources. Revert. L1 |

Lumen is itself an in-scope System. Its own record should cover hosting region, backups and restore tests, encryption at rest, who has admin access, and its audit log retention.

## 6. Search

- **v1:** Postgres full-text search over the title, the body and every string field, filtered by workspace, type, tag, owner and status. Typeahead in the UI. A `search` MCP tool. Built (VEL-538, decisions 103 to 110, ADR-0022).
- **Later:** semantic search with pgvector (Render Postgres supports it, to confirm on the chosen plan). Needs an embedding provider, so it is a cost and a vendor decision.

## 7. Surfaces

All three surfaces call the same service layer. There are no UI-only endpoints. (Kelpie follows the same rule. It keeps agents and humans seeing the same thing.)

### 7.1 Web UI

- Top bar across the page: the brand, then the top menu (Handbook, Data and Compliance), then the search box and the account menu. Data groups Projects, Systems, People and Vendors. Compliance groups Frameworks, Obligations, Controls and Evidence.
- Sidebar below the top bar: the workspace switcher, then the current group's sections, with Settings at the foot. On a phone or tablet the top menu and the sidebar fold into one drawer.
- List views with filters and saved sorts. Vendors default to "renewal soonest".
- Detail view: fields on the right, markdown body in the middle, links and history below.
- Markdown editor with preview and paste-to-upload images. No real-time co-editing; optimistic concurrency warns on a conflicting save.
- Handbook as a tree, browsable by tag.
- "Needs attention": records past their review date, renewals in the next 90 days, vendor reviews and certifications due, pending proposals.
- Activity feed per workspace: who changed what, and through which surface (UI, API, MCP).

Design matters (goal 3). Proposal: start from a component kit (shadcn/ui on Tailwind) and keep Kelpie's look where it helps staff move between them.

### 7.2 REST API

`/v1`, JSON, cursor pagination, idempotency keys on create, `If-Match` on update. OpenAPI generated from the Zod schemas. Accepts session cookies and API keys. OAuth access tokens work on `/mcp` only, and `/v1` refuses them (decision 92, ADR-0019).

### 7.3 MCP server

Streamable HTTP at `/mcp` on the same service, using the official TypeScript MCP SDK. Stateless, with bearer tokens only: API keys, and OAuth access tokens issued for `<public URL>/mcp` (VEL-550, ADR-0019). A session cookie is not accepted (decisions 75 and 76, ADR-0016).

Proposed tools:

| Tool | Does |
|---|---|
| `lumen_guide` | Returns how to use Lumen: types, conventions, what not to store, how to cite sources. Also exposed as an MCP resource. The first version is the Kelpie section only (VEL-564) |
| `workspaces_list` | Workspaces this credential can reach |
| `types_list`, `type_describe` | Record types, what each is for, and their field schemas. Built (VEL-544) |
| `search` | Full-text search with filters, across every workspace the credential reaches or one. Built (VEL-538, decisions 103 to 110) |
| `records_list` | Filtered list of one type, including by part of the title and by tag name. Built (VEL-544) |
| `record_get` | One record, with links and Kelpie refs. Built with links (VEL-544); Kelpie refs built with VEL-564 |
| `record_create`, `record_update` | Update needs `expected_revision`. Both take `change_summary` and `sources` |
| `record_archive` | Soft delete only. No hard delete over MCP |
| `link_create`, `link_delete` | |
| `external_ref_add`, `external_ref_remove` | Add or remove a reference to an item in another system, such as a Kelpie company. Both take `expected_revision`, `change_summary` and `sources`. Built (VEL-564) |
| `record_history` | Revisions of a record. Built (VEL-544) |
| `record_link_history` | Links made and removed from or to a record, with who, where from, why and from what. Built (VEL-581) |
| `review_queue` | Records past review date, renewals due, pending proposals |
| `record_verify` | Marks a record checked and still correct, and sets the next review date |

Every workspace-scoped tool takes `workspace_id`, for every credential (decision 77). There is no hidden "current workspace". Kelpie made the same choice, for the same reason: a hidden default sends records to the wrong place. Kelpie asks for it only when a credential reaches several workspaces. Lumen asks always, because a key almost always reaches several (ADR-0015), and a tool list that changes shape with membership breaks clients that cached it.

### 7.4 Authentication

Better Auth (the user's suggestion, proposed for D2), with these plugins:

- **organization**: workspaces, members, roles, invitations.
- **api-key**: workspace-owned keys, hashed at rest, shown once.
- **OAuth 2.1 provider** (`@better-auth/oauth-provider`) and **CIMD** (`@better-auth/cimd`), both pinned at exactly 1.7.28: Lumen is its own authorisation server for MCP clients, with protected resource metadata, PKCE, dynamic client registration and client ID metadata documents. Access tokens are opaque and looked up on each request; there is no JWT plugin (VEL-550, ADR-0019).
- **Google** as the only sign-in provider (decided), limited to the company's Google Workspace domain or domains and to invited addresses. No email and password. The one exception is the platform admin's break-glass passkey (§3).

Caution: Better Auth's MCP and OAuth provider plugins changed shape between 1.5, 1.6 and the 1.8 beta. The 1.8 beta docs say the `mcp()` plugin *is* the OAuth provider and must not be combined with `oauthProvider()`. Pin a version at the start of L0, in the VEL-513 spike, and test against real clients (Claude Code, Claude.ai connectors, ChatGPT) before relying on it.

Kelpie built its own OAuth for MCP (`kelpie/docs/plans/features/mcp-oauth.md`). Its spec is a good checklist of what the MCP authorisation spec requires, even though Lumen will use Better Auth instead.

## 8. Kelpie integration

### What it does

- A Vendor links to its **Company** in Kelpie. The vendor's contacts are the People holding Positions at that Company in Kelpie. Lumen shows them; it does not store them.
- A Project may link to Kelpie Partnerships, Deals or Opportunities (for example a Project that delivers a client engagement).
- A Lumen Person matches a Kelpie user by work email, so "owner" means the same human in both.

### How

- One **Kelpie connection** per Lumen workspace: Kelpie base URL and a Kelpie workspace API key, sealed at rest with AES-256-GCM under `SECRET_ENCRYPTION_KEY` (ADR-0024). Key rotation is deferred: the owner decided on 2026-12-05 that nothing needs rotating yet.
- A Kelpie reference is an **external reference** with provider `kelpie` (built: VEL-557, ADR-0026). It stores the provider, the Kelpie object type and id, plus a small cached snapshot (display name, summary, URL, and since VEL-560 a status: the pipeline stage label of a deal, opportunity or partnership, decision 153), so lists render without a call to Kelpie. Adding or removing one makes a revision. A refresh updates the snapshot, and clears the gone mark when the item is found again. An item Kelpie no longer has is marked gone, not removed.
- Kelpie **webhooks** refresh snapshots and flag refs whose target was deleted. A nightly job reconciles anything missed.
- The UI has a picker that searches Kelpie when you link a record.
- MCP returns external references with their ids (VEL-564). An agent connected to both servers follows them with Kelpie's own tools. Lumen does not proxy Kelpie's MCP in v1.

We use **Kelpie Cloud** (decided), which runs on Fly.io in Sydney (`kelpie/docs/operations/fly.md`). Kelpie's REST API, API keys, webhooks and MCP are documented as built in `kelpie/docs/context/product.md` and `kelpie/kelpie-crm/docs/api-reference.md`. The VEL-555 spike confirmed them against Kelpie Cloud at `https://au.kelpiecrm.com`: see [`../architecture/kelpie-api.md`](../../../../docs/architecture/kelpie-api.md). Three findings change the design above. The connection's key needs the scopes `read:objects`, `members:read`, `pipeline_stages:read` (added for VEL-560, decision 156) and `webhooks:write`; the default key lacks the last three. Kelpie members cannot be looked up by email, so Lumen lists them and matches emails itself. A webhook body carries only the record's type and id, so each event costs one call to refresh the snapshot. Which Kelpie workspace each Lumen workspace connects to is Q11.

## 9. Built for agents

### 9.1 Agents maintain the content

- **Provenance on every write.** Each revision records the actor (user, API key, or OAuth client acting for a user), the surface (UI, API, MCP), a change summary, and sources (URLs, file paths, ticket ids). Agents are told to cite sources and must not invent facts. `lumen_guide` says so.
- **Revisions for everything.** Any change can be seen and reverted.
- **Optimistic concurrency.** Writes carry the revision they were based on. A stale write fails with the current version, so an agent re-reads rather than overwrites.
- **Review dates and verification.** Each type has a default review interval (for example vendors 6 months, policies 12 months). `review_queue` lists what is due. A scheduled agent can work the queue and call `record_verify` or propose changes.
- **Proposals.** Per workspace and type, agent writes can land as a **proposal** that an editor approves in the UI, instead of a direct change. Proposed default: proposals for Page kind "policy" and for Person; direct writes for everything else. Decision D5.
- **Guardrails.** No hard delete over MCP. A content check rejects obvious secrets (API key patterns, private keys) and flags likely patient identifiers. Rate limits per credential, tighter for writes (decisions 80 to 82, ADR-0017).
- **Discoverability.** `lumen_guide`, `types_list` and `type_describe` mean an agent can work out the model without reading the code.

### 9.2 Agents build and maintain the code

Lumen's repository is `velvet-tiger/lumen` on GitHub (public), cloned at `projects/lumen/lumen`. It is set up so an agent can pick up any task cold:

- `AGENTS.md` (and `CLAUDE.md` importing it) with stack, commands, layout, domain names and rules, kept current.
- A `docs/` tree: context, architecture, ADRs, plans, and a **state tracker** saying what is built (the pattern the Ravana codebase uses).
- One command each to set up, run, test, typecheck and lint. Tests run against real Postgres in Docker.
- The record types, MCP tools, REST routes and OpenAPI document are generated from or checked against the same Zod schemas, so they cannot drift apart. A test fails if a type lacks an MCP description.
- CI on every push. Render preview environments for pull requests.
- Work tracked in the Lumen project in Linear. Commits and pull requests name the Linear issue.
- Seed data so an agent can see a realistic workspace locally.
- Lumen is itself a Project and a System in Lumen. Its own record links to its repo and runbooks.

## 10. Stack and hosting (proposal)

| Layer | Proposal | Why |
|---|---|---|
| Language | TypeScript on Node | Same as Kelpie and the Literad back office decision (Literad design §14, in the Literad working folder). Agents already work in it here |
| Server | Hono | Same as Kelpie |
| Database | PostgreSQL 16+ with Drizzle | Same as Kelpie. JSONB, full-text search, pgvector later |
| Auth | Better Auth | §7.4 |
| Jobs | pg-boss | Same as Kelpie. No Redis needed |
| UI | React, Vite, React Router, Tailwind, shadcn/ui | Same family as Kelpie |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP | |
| Files | S3-compatible storage | Render disks tie you to one instance |
| Hosting | Render: one web service, one background worker, Render Postgres, a `render.yaml` blueprint | User's preference |

**Region.** Render has no Australian region. Its regions are Oregon, Ohio, Virginia, Frankfurt and Singapore, and a Sydney region has been "planned" on its feedback board since 2021. Singapore is the closest. Lumen holds no patient data, so this may be acceptable, but People records are personal information and vendor contracts are commercially sensitive. Kelpie's cloud runs on Fly.io in Sydney. Storing People records overseas may count as a cross-border disclosure under APP 8, depending on the hosting contract (check the OAIC guidance), and ISO 27001 will ask where our data lives. Decision D4: Render Singapore, or Fly.io Sydney, or another Australian host.

**Size.** About 5 users at first. The smallest paid Render web service, a small worker and a basic Postgres plan with backups are enough. Choose a Postgres plan with point-in-time recovery if one is affordable, because backups and restore tests are part of §5.6.

## 11. Phases

Each phase ends with something usable.

**L0: Foundation**
- Linear project Lumen (P-VEL-8) exists, with L0 to L4 as milestones. File L0 issues there.
- Repository (`velvet-tiger/lumen` on GitHub, created as `literad/lumen`; docs added in VEL-514), agent instructions, docs tree, CI, `render.yaml`, staging deploy.
- Better Auth: Google sign-in, invitations, workspaces, roles. Platform admin screens.
- Audit log, and the access-review export (§5.6).
- Done when: a platform admin can create the Company, Nextrad and Literad workspaces and invite people, and each person sees only the workspaces they belong to.

**L1: Records and handbook**
- Record engine, links (including across workspaces), revisions, tags, attachments.
- The compliance-readiness fields and views in §5.6.
- Types: Page, Vendor, Project, System, Person.
- UI: lists, detail, edit, handbook tree, search, needs-attention view.
- REST `/v1` with OpenAPI.
- Seed the first content from this workspace: Adva, Kailo Hub and Render as Vendors; Literad and Job board as Projects; `ravana-server` and the Adva connector as Systems.
- Done when: staff use Lumen to find who owns a vendor and when it renews.

**L2: Agent surface**
- MCP server with the §7.3 tools.
- Workspace API keys.
- OAuth 2.1 for MCP clients, tested with Claude Code, Claude.ai and ChatGPT.
- Provenance, `expected_revision`, `lumen_guide`, review queue, content guardrails.
- Done when: an agent connected over OAuth can add a vendor with sources, and a human sees who did it and why.

**L3: Kelpie**
- Kelpie connection, external references with provider `kelpie`, picker, webhook refresh, nightly reconcile.
- Done when: a Vendor shows its Kelpie contacts, and they update when Kelpie changes.

**L4: Compliance and upkeep**
- Compliance type(s) for the APPs, vendor due diligence and ISO 27001, once the shape is agreed.
- Proposals and approvals.
- Renewal and review reminders by email (and Slack if wanted).
- Scheduled maintenance agent working the review queue.
- Semantic search, PDF text extraction.

L1 and L2 can overlap: an early read-only MCP server helps seed content.

## 12. Decisions

### Decided (2026-11-28)

| # | Decision |
|---|---|
| 1 | Lumen is a **new application**, not an assembly on Kelpie's packages. It keeps Kelpie's patterns (same stack, one API for UI and agents, explicit workspace on each multi-workspace MCP call) without depending on Kelpie's code. Kelpie's core is a CRM, it uses its own auth, its custom object types are not built, and coupling the two release cycles would slow both |
| 2 | Three workspaces: **Company**, **Nextrad** and **Literad** (§3) |
| 3 | Records can **link across workspaces** (§5.4) |
| 4 | Sign-in is with **Google Workspace** (§3, §7.4) |
| 5 | The Kelpie integration targets **Kelpie Cloud** (§8) |
| 6 | Lumen holds **no HR data**. Pay, leave and employment records stay in Xero (§5.3) |
| 7 | **Lumen's handbook is canonical**. Kelpie's handbook, if kept, links to it (§1) |
| 8 | Work is tracked in **Linear**: project Lumen (P-VEL-8) in the Velvet-tiger team, with milestones L0 to L4 (§11) |
| 9 | No compliance programme yet, but build for **the Privacy Act and APPs, vendor due diligence and ISO 27001** from the start (§5.6). Clinical credentialing belongs in Literad, not Lumen |
| 10 | About **5 users** at first (§3, §10) |
| 11 | Literad and Nextrad are **separate legal entities**, each its own APP entity (§3) |
| 12 | The platform admin has a **break-glass passkey** sign-in, logged on every use (§3) |
| 13 | The audit log is kept for **7 years** (§5.6) |
| 14 | There is **no parent entity**. Contracting entity is Literad, Nextrad or both (§3). Decision 133 makes the entities a managed list |
| 15 | The code lives in the GitHub repository **`velvet-tiger/lumen`** (https://github.com/velvet-tiger/lumen). It began as the private `literad/lumen`, and is public since December 2026. It is cloned locally at `projects/lumen/lumen` in the Literad working folder. Default branch `main` |
| 16 | The audit log is written in the **same transaction** as each change, and the database keeps it append-only (§5.6, ADR-0004) |
| 17 | Changes made with `make` commands are recorded with surface **`cli`** and actor **`operator`**, alongside UI, API and MCP (§5.6) |
| 18 | The audit log holds **email addresses** of actors and invitees. The log stream carries ids only (§5.6) |
| 19 | A platform admin administers Lumen through **`/v1/admin`**: create and rename workspaces, give any account a role, invite to sign in, revoke and reinstate. Anyone else gets 404. Some of these writes bypass the organization plugin's permission model (§3, §7, ADR-0005) |
| 20 | Workspace invitations last **seven days**, and an owner can resend one, which replaces it with a new invitation (§3) |
| 21 | Records are stored in **one generic `record` table** with a type column, typed fields in JSONB checked by Zod in code, and a markdown body (D3, VEL-525, §5.1, ADR-0006) |
| 22 | ~~**Person names are visible to every member** of any workspace, to choose an owner. A full Person record and its owned records are for Company members only (VEL-537, §5.3, ADR-0007)~~ Superseded by 176 and 178 |
| 23 | A Person **matches a platform account by work email**, compared when read. No link is stored. ~~Work emails are unique among Persons~~ Uniqueness superseded by 179 (VEL-537, §5.3) |
| 24 | A Person's **manager is a Person id in the typed fields**, checked by the service, until links (VEL-528) can hold it (VEL-537, §5.3) |
| 25 | Superseded by decision 39. It was: a Person's **capabilities are short text values** until the capabilities taxonomy (VEL-529) replaces them (VEL-537, §5.2) |
| 26 | **Every Person record is classified as personal information**. A Person's page lists current owned records only, at most 500 (VEL-537, §5.3, §5.6) |
| 27 | **Owners stay in `record.owner_id`** and show as derived `owned_by` links. They are not copied into the links table (VEL-528, §5.4, ADR-0008) |
| 28 | A Person's **manager stays in the typed fields** for now (decision 24). A follow-up will move it to a link (VEL-528, §5.3) |
| 29 | A **hard delete removes the record's links**, both ways, and the `record.deleted` audit entry counts them (VEL-528, §5.4, ADR-0008) |
| 30 | A link's far end that the caller cannot reach **shows only its workspace** (VEL-528, §5.4, ADR-0008) |
| 31 | ~~A restricted far end that is a **current Person shows the Person's name**, with the workspace in brackets, as decision 22 allows. Nothing else about the Person, and no link to their page. An archived Person stays restricted (VEL-528, §5.4, ADR-0008)~~ Superseded by 178 |
| 32 | Capabilities are renamed **Tags** throughout: the domain term, the plan, the code and the UI (VEL-529, §5.2, ADR-0009) |
| 33 | **Each workspace has its own tag list.** Owners and editors manage it; viewers read it (VEL-529, §5.2, ADR-0009) |
| 34 | `make seed` gives Company, Nextrad and Literad the **starter tags**: HR, IT, Software engineering, Finance, Legal, Clinical operations, Sales and marketing (VEL-529, §5.2) |
| 35 | A **tag in use is archived, not deleted**. Archived tags are hidden from pickers but stay on records that have them. Delete works only on an unused tag (VEL-529, §5.2, ADR-0009) |
| 36 | A record list **filters by one tag at a time**, in the UI and the API (VEL-529, §5.2) |
| 37 | **Tag renames have no `If-Match`.** The record envelope keeps `If-Match` (VEL-529, §5.2) |
| 38 | **Tags are part of the record envelope** and change through record create and update, so revision, `If-Match` and `record.updated` apply (VEL-529, §5.2, ADR-0009) |
| 39 | A **Person's free-text `capabilities` field is replaced by envelope tags** from ~~the Company list~~ their own workspace's list (the Company part superseded by 176). Supersedes decision 25 (VEL-529, §5.2, §5.3) |
| 40 | **Audit entries for tags hold ids only**, no names, as record entries omit titles (VEL-529, §5.2, §5.6) |
| 41 | A record has **at most 20 tags** (VEL-529, §5.2) |
| 42 | A Vendor's **renewal date is required** on every vendor, an evaluated one included: it is then the date a decision is due. The term is in whole months and the notice period in whole days (VEL-534, §5.3) |
| 43 | A Vendor's **next due-diligence review is the record's review date**, with a 12-month interval to confirm. There is no separate field (VEL-534, §5.3, §5.6) |
| 44 | **Record types declare their list sorts and columns**: date fields a list may sort on, a default sort, and fields shown as columns. The vendor list opens soonest renewal first (VEL-534, §5.1, ADR-0010) |
| 45 | **Vendors can be in any workspace.** The contracting entity, Literad, Nextrad or both, is a required field (VEL-534, §3, §5.3). Decision 133 makes it a list from the managed list |
| 46 | **A type can hide statuses from its list.** A list of one type leaves them out unless asked: `includeHidden=true`, or a filter on the status. Vendor hides `ended`, so an ended vendor's old renewal date does not put it first (VEL-534, §5.3, ADR-0010) |
| 47 | A **System's Projects are "Belongs to" links**, not a field. They are not enforced on create, because a link needs the record to exist first. The needs-attention view (VEL-539) flags a System with none (VEL-536, §5.3, §5.4) |
| 48 | A **System's hosting provider is a "Hosted on" link to a Vendor**, with the environment or environments in the link's note, such as "prod, staging". One link per Vendor, since two records have at most one link of each kind. A location row holds the environment, region and addresses only (VEL-536, §5.3) |
| 49 | **System hides `retired` from its list**, as Vendor hides `ended`. Kind is optional. Systems can be in any workspace. The 12-month review interval is a proposal to confirm (VEL-536, §5.3) |
| 50 | **The handbook tree lives in its own table**, `page_tree`, not in a Page's fields: one row per Page, with its parent and a sort key among its siblings. Both keys name the pair (id, workspace), so a parent is always in the Page's workspace. Sort keys leave room between them, so a move rewrites only the moved row (VEL-533, §5.3, ADR-0012) |
| 51 | **Page statuses are draft and published only.** The record archive stands in for "archived" (VEL-533, §5.3) |
| 52 | **A Page needs an owner** (VEL-533, §5.3) |
| 53 | **Drafts are seen by editors and owners only.** A type may declare editor-only statuses; to a viewer, a record in one is out of reach on every read. A link to or from a draft the caller cannot see, in a workspace the caller reaches, is left out of their link lists, both ways and on a Person's owner links. Link ends in workspaces the caller cannot reach stay restricted. A published child of a hidden draft shows at the top with no parent. A platform admin gets no other view (VEL-533, §3, §5.4, ADR-0011) |
| 54 | **Page links**: `related` Page to Page ("Related pages" both ways), and `about` Page to Project, System and Vendor ("About", inverse "Handbook pages"). A System's `runbook` link to a Page now works (VEL-533, §5.3, §5.4) |
| 55 | **Pages move by drag and drop** (dnd-kit) **and by keyboard buttons**: up, down, indent (last child of the page above) and outdent (next sibling of the parent). Editors and owners only. A move needs `If-Match`; a stale move reloads the tree (VEL-533, §5.3, §7.1) |
| 56 | **Revisions are full copies in their own table**, `record_revision`: one row per revision with the whole record after the change, and its provenance: the actor (account, API key or OAuth client), the surface, a summary and sources. Every write that raises a record's revision makes exactly one, in the same transaction. The database keeps rows as written (VEL-527, §9.1, ADR-0013) |
| 57 | **Viewers do not see draft-era revisions.** In a workspace where the caller is a viewer, a revision made while the record was in an editor-only status is left out; the history says how many are hidden (VEL-527, ADR-0011, ADR-0013) |
| 58 | **A hard delete removes the record's revisions.** The audit entry of the delete stays (VEL-527, ADR-0013) |
| 59 | **A revert restores** the title, slug, status, owner, body, fields, classification, review date and tags of an earlier revision, as a new revision. It does not change the archive state, links or a Page's place in the tree. It runs through the update checks and refuses an archived record (VEL-527, ADR-0013) |
| 60 | **Each revision stores its tags with their names at the time**, so a later rename does not change history (VEL-527, VEL-529, ADR-0013) |
| 61 | **Editors and owners revert.** Viewers see history only (VEL-527) |
| 62 | **A summary is at most 500 characters, and a write cites at most 20 sources of at most 2,000 characters each.** The owner approved these limits (VEL-527) |
| 63 | **MCP writes need a summary and at least one source**, refused as `provenance_required` otherwise. The UI and REST API may leave them out (VEL-527, §9.1) |
| 64 | ~~**Workspace API keys belong to a workspace and act with an editor or viewer role there.** Owners create, list and revoke them. A key cannot manage keys (VEL-542, ADR-0014)~~ Superseded by 71 to 74 |
| 65 | **Revoking a key disables it and keeps its row, last use and audit trail.** A disabled key is refused on its next request. The access review (VEL-552) reads it (VEL-542, ADR-0014) |
| 66 | **A key's rights are its role's rights in its workspace.** Scopes, which plan §3 mentions, are not built (VEL-542, ADR-0014) |
| 67 | **Keys reach the record, link, tag and handbook routes, and the type list, owner candidates and link targets those routes need.** Every other route keeps the session cookie (VEL-542, ADR-0014). Link targets were removed in VEL-600 |
| 68 | **A key's secret is stored as a hash only.** Lumen keeps the last four characters for lists. A hash is not the credential, so AGENTS.md's rule against holding credentials allows it (VEL-542, ADR-0014) |
| 69 | **No per-key request limit until VEL-549.** The plugin's default limit of 10 requests a day is off (VEL-542, ADR-0014). Lumen's own per-credential limits replace this (decision 80) |
| 70 | **VEL-513 and VEL-531 do not block VEL-542.** The API key part of VEL-513 is covered by the spike, and keys need neither the OpenAPI document nor idempotency keys (VEL-542) |
| 71 | **API keys belong to a person.** A key is the person's credential, so it goes when the person goes, and it follows their access. Migration 0019 moves keys from workspaces to people (VEL-542, ADR-0015) |
| 72 | **A key acts for its person in every workspace they are in, at the lower of the key's role and the person's role there.** The key's role is a ceiling of editor or viewer, so a key never grants more than its person has (VEL-542, ADR-0015) |
| 73 | **Any signed-in person makes keys for themselves, if they are in at least one workspace.** A key stops at once when its person loses a workspace (VEL-542, ADR-0015) |
| 74 | **Revoking a key disables it. The person revokes their own keys, and an owner of a workspace revokes a key whose person is a member there.** Owners see those members' keys in the workspace's Settings (VEL-542, ADR-0015) |
| 75 | **The MCP endpoint is stateless Streamable HTTP at `/mcp`.** Each POST gets a fresh server whose tools act as that request's caller on the `mcp` surface. Answers are JSON. GET and DELETE answer 405 (VEL-543, §7.3, ADR-0016) |
| 76 | **MCP takes a bearer token only**, never the session cookie. A 401 carries `WWW-Authenticate: Bearer realm="lumen"`, with `error="invalid_token"` when a token was refused; `resource_metadata` comes with VEL-550. A request with a foreign Origin is refused with 403 (VEL-543, §7.3, ADR-0016) |
| 77 | **Every workspace-scoped MCP tool takes `workspace_id`, for every credential**, not only one that reaches several workspaces. An unknown id and an unreachable id get the same answer. `workspaces_list` gives the ids (VEL-543, §7.3, ADR-0016) |
| 78 | **MCP reads record no audit entry.** Each tool call writes one log line with ids only (VEL-543, §5.6, ADR-0016) |
| 79 | **`workspaces_list` gives each workspace's id, slug, name and the credential's role there.** For an API key that is the lower of the key's role and its person's role (VEL-543, §7.3, ADR-0015) |
| 80 | **Rate limits count per credential, in process memory, over a one-minute window.** An API key and an OAuth grant: 120 requests and 30 writes a minute. A signed-in person, across their sessions: 600 requests and 120 writes. A write also counts as a request. Over a limit: 429 with `Retry-After` (VEL-549, §9.1, ADR-0017) |
| 81 | **The first refused request of each window writes one `rate_limit.exceeded` audit entry** per credential and limit. Later refusals in that window are logged only (VEL-549, §9.1, ADR-0017) |
| 82 | **Rate limits are constants in code**, not configuration (VEL-549, ADR-0017) |
| 83 | **Every record type declares a short description in the registry**, and the registry refuses a blank one. `types_list`, the MCP tool descriptions and the types API show it (VEL-544, §5, §7.3) |
| 84 | **A record list filters by part of the title**, ignoring case, with `%`, `_` and `\` matching themselves. `title` in the service and on `records_list`, `title=` on the REST list (VEL-544, §7.3) |
| 85 | **The MCP `search` tool waited for full-text search (VEL-538), and is now built (decision 110).** Before it, `records_list` with `title` found a record by name, and still does (VEL-544, VEL-538, §6, §7.3) |
| 86 | **MCP tools answer with compact JSON as text only**, with no `structuredContent` and no `outputSchema`, since agents pay for every token. Keys are short and in snake_case (VEL-544, §7.3) |
| 87 | **A record list filters by a tag's name** as well as its id: ignoring case, archived tags included. A name the workspace has no tag for is refused as `tag_invalid`, so an agent learns it guessed wrong. An unknown tag id still gives an empty page. `tag` on `records_list`, `tagName=` on the REST list (VEL-544, §5.2, §7.3) |
| 88 | **MCP `record_create` requires an idempotency key**, kept per credential for 24 hours (the window is the owner's decision). The same key with the same arguments answers with the record it made and writes nothing; with other arguments it is refused as `idempotency_key_reused`. The key commits with the create, in `idempotency_key` (VEL-545, §9.1, ADR-0018) |
| 89 | **MCP link writes need a change summary and sources**, like record writes (decision 63). Every link created or removed, from any surface, writes a row in the append-only `record_link_change` table in the same transaction (VEL-545, §9.1, ADR-0018) |
| 90 | **MCP writes check the exchange's abort signal just before commit; an aborted one rolls back and answers `cancelled`.** So an abandoned MCP exchange leaves nothing behind unless it had already committed (VEL-545, §7.3, ADR-0018) |
| 91 | **A record's link history follows the source and the far end.** Provenance belongs to the link's source: a change made to the record from a source the caller cannot see shows no id, actor, surface, summary or sources. A far end kept from the caller in their own workspace, such as a draft page a viewer cannot see, leaves the change out. A far end that no longer exists is shown, as deleted, only to a caller who is editor or owner in every workspace they reach, by effective role, so a viewer-level key counts as a viewer: a deleted record keeps no status or workspace, so Lumen cannot tell whether the caller could have seen it. A viewer role anywhere leaves those changes out. The owner kept this broad rule on 2026-12-01, since hard deletes are rare; storing the target's workspace on each change would narrow it to viewers of that workspace, if people miss those rows. The label falls back to the stored kind when the registry no longer declares the pair. A link change keeps no status, so a viewer sees the link changes made while the record was a draft, though not its draft revisions: an accepted limit (VEL-581, §9.1, ADR-0018) |
| 92 | **OAuth access tokens work on `/mcp` only.** `/v1` keeps sessions and API keys. The only resource a token may be issued for is `<public URL>/mcp` (VEL-550, §7.2, §7.4, ADR-0019) |
| 93 | **MCP clients register by Client ID Metadata Documents and by open dynamic client registration** (RFC 7591), limited per client IP. Registering grants no access (VEL-550, §7.4, ADR-0019) |
| 94 | **OAuth scopes are `lumen:read`, `lumen:write` and `offline_access`.** One access level per approval, for every workspace ticked; write includes read. Read acts at most as a viewer, write at most as an editor, and never above the person's own role. A workspace not ticked is not found (VEL-550, ADR-0019) |
| 95 | **Each approval keeps its own connection.** Approving the same client again, from another device or to step up to write, makes a new connection and leaves the earlier one working; each is listed and revoked on its own. A token is bound to the connection whose approval issued its code. A step-up keeps the earlier connection (decision 100) (VEL-550, owner decision 2026-12-01, ADR-0019) |
| 96 | **Only the person sees and revokes their own connected apps.** An owner or admin view waits for VEL-552. The owner connected Claude.ai through a tunnel on 2026-12-02 (VEL-550, ADR-0019) |
| 97 | **Confidential clients' secrets are stored encrypted, not hashed.** The OAuth plugin refuses hashed client secrets without its JWT plugin; Lumen issues no ID tokens and a secret alone grants nothing (VEL-550, owner decision 2026-12-01, ADR-0019) |
| 98 | **A client's redirect URIs must all send codes to one host**, loopback on any port counting as one. Confirmed by the owner's Claude.ai test on 2026-12-02: Claude.ai registers by CIMD with its client id and redirect on `claude.ai` (VEL-550, owner decision 2026-12-01, ADR-0019) |
| 99 | **A rotated refresh token may be sent again for 30 seconds** and gets the same answer, with no new tokens, when the request matches. A different request inside the window is refused and ends nothing. Outside the window, reuse is refused and ends every refresh-linked token of the person and client (narrowed to one connection by decision 101). Cost: a stolen refresh token used within 30 seconds of its rotation is not detected as reuse (VEL-550, owner decision 2026-12-01, ADR-0019). *Implementation measures, not owner decisions:* the plugin keeps each rotation's answer encrypted on the old refresh token row, so a job of Lumen's clears it a minute or so after the window; every replay and reuse is logged, with ids only |
| 100 | **A step-up keeps the earlier connection.** The consent page lists the person's live connections to the same app (the same client registration: an app that registers again is a new client, listed separately), with access, workspaces and times, says approving adds a connection, and links to Connected apps to revoke an earlier one. It offers no revoke itself (VEL-550, owner decision 2026-12-01, ADR-0019) |
| 101 | **Reusing a refresh token ends only that token's connection.** Reuse of a rotated refresh token after the 30-second window, or revoking an already-rotated or already-revoked one, ends that connection's refresh tokens and their access tokens, and leaves the person's other connections to the same client working. Done with a `patch-package` patch to the pinned OAuth plugin, applied on install and failing the install if it no longer applies; an upstream change is to follow (VEL-582, owner decision 2026-12-02, ADR-0019). Since 2026-12-22 the patch ships in Lumen's fork of the plugin instead (decision 186, VEL-761) |
| 102 | **A platform admin can remove the content of one revision, in place.** The title, short name, body, fields, summary and sources are cleared for every reader, the history included. The number, time, actor, surface, status, owner, tags, classification and review date stay. The current revision and an already removed one are refused. A revert to a removed revision is refused. The reason is `secret`, `patient_information` or `other`. The audit entry `record.revision_redacted` holds ids and the reason, never the content, and commits with the removal. Members see "Content removed on" the date, with no name. The admin sees no content. The guard is a trigger, so until the role split (VEL-511) the application role can set its key itself (VEL-578, ADR-0021; amends ADR-0013) |
| 103 | **Search reads one generated, stored tsvector on `record`**, with a GIN index: the title at weight A, every string value in the typed fields at weight B, and the body at weight C, with the `english` configuration. No trigger, and no per-type list of searchable fields (VEL-538, §6, ADR-0022) |
| 104 | **Only the first 50,000 characters of a body are searchable.** A tsvector cannot exceed 1 MiB, and a full-length body of distinct words would make the save fail (VEL-538, ADR-0022) |
| 105 | **Search sits behind a `SearchIndex` interface**, with Postgres as its one implementation, so semantic search can be added later without changing the routes, the MCP tool or the UI (VEL-538, §6, ADR-0022) |
| 106 | **Search covers every workspace the caller reaches**, or one they name. A workspace they cannot reach answers `not_found`. Statuses a list hides, such as an ended vendor, are included; an editor-only status follows the scope; archived records only on request. Only types the registry holds are searched. A tag filter is a tag's name and needs a workspace (VEL-538, ADR-0022) |
| 107 | **The search text takes quoted phrases, `or` and a leading `-`** (`websearch_to_tsquery`), 1 to 200 characters. Text with no word to look for matches nothing: only stopwords, or terms that can all be satisfied by absence, that is negated words alone (`-draft`) or a word joined with `or -word` (`acme or -vendor`). Suggestions match titles, the last word as a prefix, at most 8 (VEL-538, ADR-0022) |
| 108 | **Results rank by relevance, then the latest update, then id**, with an opaque cursor that is refused for another search (`invalid_cursor`). Pages are 20 by default on REST, 10 on MCP, and at most 50 (VEL-538, ADR-0022) |
| 109 | **A snippet is plain-text segments, never HTML.** REST sends `{ text, match }` segments and the UI marks matches itself. MCP sends one string with each match in `**` (VEL-538, decision 86, ADR-0022) |
| 110 | **The MCP `search` tool is global** and takes a workspace id as `workspace`, since `workspace_id` belongs to workspace-scoped tools. `GET /v1/search` and `GET /v1/search/suggest` take a session or an API key; an OAuth token gets 401 there (decision 92) (VEL-538, §7.2, §7.3, ADR-0022) |
| 111 | **Attachments live in S3-compatible object storage, behind an `ObjectStore` interface.** The provider waits on the hosting decision (D4, VEL-511). Local development and the tests use SeaweedFS 4.56 in Docker, since MinIO no longer publishes community images (VEL-530, §5.5, ADR-0023) |
| 112 | **Lumen serves every file itself, with the record's permissions.** The bucket stays private and no presigned URL is issued. Anyone who can see the record lists and downloads its files; editors and owners upload and remove them; an archived record's files do not change until it is restored. A file the caller cannot reach answers `not_found` (VEL-530, ADR-0023) |
| 113 | **Only PNG, JPEG, GIF and WebP images open in the browser.** Every other file, SVG included, downloads as `application/octet-stream` with `Content-Disposition: attachment`. Every download says `nosniff`, a sandboxing CSP and `private, no-store` (VEL-530, ADR-0023) |
| 114 | **A file may be at most `ATTACHMENT_MAX_BYTES`, 25 MiB by default, at most 100 MiB.** The web service holds an upload in memory while it stores it. It checks the record and the caller's role before it reads a body, takes at most 4 uploads at once and 2 per credential (429 `uploads_busy` and `too_many_uploads`), and gives a body 60 seconds to arrive (408 `upload_timeout`). The 25 MiB default is a proposal to confirm (VEL-530, ADR-0023) |
| 115 | **Upload and remove write `attachment.uploaded` and `attachment.deleted` audit entries in the same transaction as the row.** An entry names the record, size and content type, never the file name, as with a record's title. Attachments are not part of revisions (VEL-530, ADR-0004, ADR-0013, ADR-0023) |
| 116 | **A daily job removes objects no row names**, once they are an hour old: those of hard-deleted records, and any a failed delete left behind (VEL-530, ADR-0023) |
| 117 | **The record body loads only images attached to the record being shown**, at that record's own attachment path in Lumen. Every other image, another record's included, stays text naming its address. Pasting or dropping an image uploads it only on a saved record; the create form says to save first (VEL-530, ADR-0023) |
| 118 | **MCP shows attachment metadata in `record_get` only**: id, file name, content type, size and upload time. No MCP tool reads or adds a file yet (VEL-530, decision 86, ADR-0023) |
| 119 | **A type can refuse attachments** (`acceptsAttachments: false` in the type registry). Person does, so no file about a person, such as HR material, lands in Lumen. An upload there is refused `attachments_not_accepted`, and the UI shows no upload control (VEL-530, ADR-0023) |
| 120 | **Lumen stores one secret it must send again: a Kelpie Cloud workspace key, sealed with AES-256-GCM under `SECRET_ENCRYPTION_KEY`.** The API refuses to start without the key. No rotation yet: a changed or lost key leaves every saved key unreadable, and each workspace connects again. The key appears in no answer, log or error, and only its last four characters are shown. Any later stored secret needs its own ADR (VEL-556, owner decision 2026-12-05, ADR-0024) |
| 121 | **A Kelpie connection sends its key to `https://au.kelpiecrm.com` only.** Loopback addresses (`localhost`, `127.0.0.1`) may use http, for a developer's own Kelpie. Redirects are not followed. Each Lumen workspace has one connection, which only its owner changes, with an audit entry in the same transaction. A check reads only. A key Kelpie refuses is still saved, with status `failing`. Which Kelpie workspaces Lumen connects to in general stays open as Q11 (VEL-556, owner decision 2026-12-05, ADR-0024) |
| 122 | **Compliance uses four core types: Framework, Obligation, Control and Evidence**, linked "Part of", "Addresses", "Supports", "Implemented by" and "Taken from". Core names no law or standard; each instance creates its Frameworks (VEL-566, design in `architecture/compliance-design.md`) |
| 123 | **An obligation that binds several contracting entities is one record that lists them**, not one record for each (VEL-566) |
| 124 | **Evidence has its own required expiry date**, apart from the review date, which can be cleared and moves when a record is marked reviewed (VEL-566) |
| 125 | **One working, evidenced control is enough for an obligation to be met** (VEL-566) |
| 126 | **Each control sets its own warning window** before its evidence runs out, 60 days when left out (VEL-566) |
| 127 | **Each control sets its own review interval**, 12 months when left out. A type may name a field as its records' review interval, used on create and when a record is marked reviewed (VEL-566) |
| 128 | **A control that needs work does not stop an obligation being met** when another control works. The coverage row shows a marker (VEL-566) |
| 129 | **A type may declare a rule that checks status and fields together**, run on every create and update. Obligation uses it to require a reason when not applicable (VEL-566) |
| 130 | **A risk register is out of scope for the compliance types**. It gets its own ticket (VEL-566) |
| 131 | **The coverage view is one new read**, keyed on a Framework, with a REST route and an MCP tool over one service. Coverage joins four types and three link kinds, which no generic list can do (VEL-566) |
| 132 | **This instance keeps compliance records in Company.** The Notifiable Data Breaches scheme is a group inside the Privacy Act framework (VEL-566) |
| 133 | **Contracting entities are a managed list**, in an organisation-wide `contracting_entity` table. An entry has a key that never changes and a name. A platform admin adds, renames, archives and restores entries; there is no delete. A Vendor's `contractingEntities` and a policy Page's `appliesTo` are lists of keys. A key new to a record must name a current entry; a key the record already holds may name an archived one. "Both" is now two keys. The instance seeds the starter entries and maps old values, and `make seed` converts old records with an operator revision (VEL-601, §3, §5.3, ADR-0025) |
| 134 | **A Kelpie reference is a generic external reference behind a provider.** A provider is code that names its object types, fetches a small snapshot of one item and reads a pasted id or address. Kelpie is the only provider; there is no plain-link provider. A reference stores the provider, object type, outside id and the source it came from, plus a snapshot: display name, summary and link. Nothing else from the outside system is stored. Lists and record pages read the snapshot and never call the provider. A record holds at most 20 references (VEL-557, §4, §8, ADR-0026) |
| 135 | **Adding or removing a reference changes the record.** Each names the record's revision in `If-Match`, makes one revision and writes one audit entry, in one transaction. A revision keeps the record's references by name in `record_revision.external_refs`. A revert leaves references alone (VEL-557, ADR-0026) |
| 136 | **A refresh is a cache update, not a revision.** It writes no revision. Whether it writes an audit entry is an assumption to confirm (ADR-0026). An item the provider says is gone is marked gone and kept. When the provider cannot answer, nothing changes and the reference survives (VEL-557, ADR-0026) |
| 137 | **Vendors take Kelpie companies; Projects take Kelpie deals, opportunities and partnerships.** No type takes a Kelpie person. Each type's references are declared in the instance and checked against the providers at start-up (VEL-557, §5.3, §8) |
| 138 | **VEL-557 builds the REST routes for references.** The MCP tools, `record_get` including references, and the `lumen_guide` text belong to VEL-564 (VEL-557) |
| 139 | **A provider may search its outside system.** The provider interface gains an optional `search`, and a provider's declaration says whether it searches. A provider that searches must also read ids, because a picked result is added by its id. Kelpie searches with `GET /v1/search`, one `type` per call (VEL-558, ADR-0026) |
| 140 | **A search needs editor or owner on an active record**, and a provider and object type the record's type declares. The query is trimmed and holds 2 to 200 characters. A search gives at most 10 results. Each result says whether the record already points at it (VEL-558, ADR-0026) |
| 141 | **Search results are never stored.** Only picking a result stores anything, through the add flow: snapshot fetch, revision and audit entry (VEL-558, ADR-0026) |
| 142 | **The create link opens the Kelpie collection list**, `<origin>/<collection>`, because Kelpie has no address that creates an item. Lumen never creates Kelpie records (VEL-558, ADR-0026) |
| 143 | **Each Lumen workspace may make 120 Kelpie searches a minute, and each caller at most 40 of them**, counted in process memory in a fixed one-minute window. A caller is the person who searches: their sessions, API keys and OAuth connections all draw on one share, so more keys never buy more searches. Over either, a search answers unavailable `rate_limited` without calling Kelpie, and a search refused by the caller's share spends nothing of the workspace's. Kelpie's own 429 also answers `rate_limited` (VEL-558, owner decisions 2026-12-06 after review rounds 1 and 2, ADR-0026) |
| 144 | **The paste field stays, behind a toggle.** A provider that cannot search keeps the paste form (VEL-558) |
| 145 | **VEL-558 builds no MCP tool.** The Kelpie MCP tools belong to VEL-564. The REST search route takes API keys like the other reference routes (VEL-558) |
| 146 | **A Vendor holds one Kelpie company.** A declared reference may set a `limit` on the kind it allows. The service refuses a second reference of that kind (409 `too_many_of_kind`), before the fetch and again under the record lock. The Vendor's Kelpie company declares a limit of 1 (VEL-559, ADR-0027) |
| 147 | **Contacts are the people at a Kelpie company, with the titles they hold there.** They are read live from Kelpie's people and positions lists, filtered by `company_id`, one page of 200 each. Only company references declare contacts. A deal, opportunity or partnership answers 422 `contacts_not_supported` (VEL-559, ADR-0027) |
| 148 | **Contacts are never stored.** There is no table, snapshot field, revision or audit entry for a contact. A successful read is held in process memory for 60 seconds, keyed by workspace, Kelpie source and company id. A failed read is not held (VEL-559, ADR-0027) |
| 149 | **Access checks run before the cache.** A removed connection, or one that now reaches another Kelpie workspace, ends contacts at once, even within the minute (VEL-559, ADR-0027) |
| 150 | **Contacts are read on request, by any role that reads the record.** The record page does not load them. A person opens the list, and the read runs then (VEL-559, ADR-0027) |
| 151 | **A refused contacts read says so under the reference.** The panel shows "Contacts can’t be shown right now." with Kelpie's message when it gave one. The record and its other references still load (VEL-559, ADR-0027) |
| 152 | **ADR-0026's rule that lists and record pages never call a provider holds for snapshots, and is amended for contacts.** Contacts are the one list read from a provider on request (VEL-559, ADR-0027) |
| 153 | **A reference's snapshot keeps a status: the item's stage or status, as the outside system names it.** It is null when the item has none, cleaned like a name and cut to 100 characters. Revisions do not keep it; it is cached data like the summary. Existing references show none until refreshed (VEL-560, ADR-0026 "Stage") |
| 154 | **A Kelpie deal, opportunity or partnership shows its pipeline stage label.** The provider reads `GET /v1/pipeline_stages/:id` once per fetch. A company has no stage (VEL-560, ADR-0026 "Stage") |
| 155 | **A failed stage read fails the whole fetch.** An add is refused and a refresh changes nothing, so a known stage is never wiped (VEL-560, ADR-0026 "Stage") |
| 156 | **The Kelpie key needs `pipeline_stages:read` as well as `read:objects` and `members:read`.** Kelpie's `read:objects` does not include it. The connection check reads `GET /v1/pipeline_stages?limit=1`, and a 403 there is `missing_scope` (VEL-560, ADR-0024) |
| 157 | **The panel shows the status as a neutral badge after the reference's name.** Label only, with no special tone for a closed stage (VEL-560) |
| 158 | **A Person matches a Kelpie member live, by work email, and no link is stored.** Lumen reads the Kelpie workspace's members list, holds it for 60 seconds in memory, and compares emails after trimming and lower-casing. There is no table, field or revision for a match (VEL-561, the ADR-0027 pattern) |
| 159 | **An email two or more Kelpie members share is not matched.** Lumen cannot tell which member is the Person. The Person page says so, and the owner's list shows the shared email and its members (VEL-561) |
| 160 | ~~**A Person's matches show only for connections in workspaces the caller reaches.** A connection in another workspace is left out of the Person page entirely (VEL-561)~~ Superseded by 179: a Person matches their own workspace's connection only |
| 161 | **The unmatched list is for a workspace's owners, and names Persons by name only.** Their emails are not shown, as on the owner-candidate list. Kelpie members are shown with name, email and role (VEL-561) |
| 162 | **There is no override field for a Person whose Kelpie address differs from their work email.** Owner decision, 2026-12-06. Such a Person shows as unmatched (VEL-561) |
| 163 | **The link from a Person to what they own in Kelpie waits on Kelpie.** Kelpie has no `owner_id` filter on its deals, opportunities or partnerships lists, and no page for a member's items. Owner decision, 2026-12-06 (VEL-561) |
| 164 | **Lumen registers the Kelpie webhook itself.** Owner decision, 2026-12-06. A working check registers one webhook per connected workspace for `record.created`, `record.updated` and `record.deleted`, and seals the secret Kelpie gives once. The key needs `webhooks:write`; without it the connection still works for reads and the webhook shows as failing (VEL-562, ADR-0028) |
| 165 | **A changed key or address, or a disconnect, retires the webhook.** It is deleted in Kelpie with the old key, best effort, and `kelpie_connection.webhook_removed` is audited in the same transaction as the change (VEL-562, ADR-0028) |
| 166 | **A delivery's signature is its only credential.** The route reads the raw body, at most 64 KiB, and answers 404 with no registered webhook, 401 with no matching signature, 400 for a body that is not a delivery, is outside Kelpie's time window or names another Kelpie workspace, and 202 otherwise (VEL-562, ADR-0028) |
| 167 | **An accepted delivery queues a refresh job in the same transaction as its row, and answers at once.** A repeat finds the row and queues nothing. Rows are purged after an hour (VEL-562, ADR-0028) |
| 168 | **The job refreshes every reference to the item in the workspace from one read, with no caller.** A reference with another source is left alone. No revision and no audit entry, as for a manual refresh. Only reasons that can pass (`rate_limited`, `kelpie_error`, `timed_out`, `unreachable`) are retried; any other is logged and the job dropped (VEL-562, ADR-0028) |
| 169 | **A registration is claimed before Lumen calls Kelpie, and every working check confirms the held webhook.** The claim is a conditional update to `registering`, taken over after 2 minutes. The check confirms that the secret opens and that `GET /v1/webhooks/:id` finds the webhook at Lumen's address, and registers again when either fails. When Kelpie cannot answer, the held state stays (VEL-562 review, ADR-0028) |
| 170 | **The first `lumen_guide` covers Kelpie references only.** It is a tool and the resource `lumen://guide`. The full guide stays with VEL-546 (VEL-564, decided 2026-12-06) |
| 171 | **A Contract is its own record type, and a Vendor has many Contracts.** A Contract holds the contract terms that were flat fields on a Vendor, and links to its Vendor with "For". Moving the fields off Vendor is VEL-613 (VEL-608, decided 2026-12-06) |
| 172 | **A Contract links to one Vendor only.** A link kind may declare `single`, and a second link of that kind is refused `link_limit_reached` (VEL-608, ADR-0008, decided 2026-12-07) |
| 173 | **A Contract is signed by one contracting entity.** Its `contractingEntity` holds one key from the managed list; the Vendor keeps its own list. The marker may sit on a top-level text field (VEL-608, ADR-0025, decided 2026-12-06) |
| 174 | **Each record type's page and form follow a layout declared in code in the instance.** One layout is shared by the record page and the create and edit form. It holds sections with an optional heading and one to three columns of items. Each column may take a whole-number share of the width from 1 to 4. A type with no layout gets the default order: the record page's previous order, which the form now follows too (VEL-649, ADR-0029, decided 2026-12-08) |
| 175 | **The first platform admin comes from `make bootstrap` or `BOOTSTRAP_ADMIN_EMAIL`.** Both mark the address's sign-in invitation with a pending admin grant, which its next sign-in applies once. The setting works only while no platform admin has ever been granted, by `platform_admin` or the audit log (VEL-652, ADR-0030, decided 2026-12-09) |
| 176 | **A Person lives in any workspace**, as an ordinary record under that workspace's scope. There is no person directory, and the instance contract names none. The People section lists the Persons of the workspace being viewed. Supersedes decision 22 and ADR-0007 (VEL-711, §3, §5.3, ADR-0031, decided 2026-12-15) |
| 177 | **A record's owner is a current Person in the same workspace.** Every Person field, such as a manager, a Vendor's reviewer or a System's access grantor, follows the same rule. Owner candidates are read per workspace at `GET /v1/workspaces/:slug/owner-candidates` (VEL-711, §5.3, ADR-0031, decided 2026-12-15) |
| 178 | **No exception for Person names.** A Person the reader cannot reach shows at a link's end as a plain restricted record, and owner names and revision owners name only Persons the reader can read. Supersedes decisions 22 and 31 (VEL-711, §5.4, ADR-0031, decided 2026-12-15) |
| 179 | **Work email is unique within a workspace**, by service check and by a unique index on the workspace and the lower-case email. Supersedes the uniqueness part of decision 23. A Person matches Kelpie members of their own workspace's connection only (VEL-711, §5.3, ADR-0031, decided 2026-12-15) |
| 180 | **A Person's page reveals no account or Kelpie user beyond the workspace.** It says an account signs in with the work email only when that account is a member of the Person's workspace. Only owners of the Person's workspace see the Person's Kelpie match. Any editor can write a Person with any address, so without this the page could be used to test addresses (VEL-711 review, ADR-0031, decided 2026-12-16) |
| 181 | **Lumen ships as npm packages.** An adopter's app depends on them and takes updates with `npm update`, with no fork or merge. Supersedes ADR-0020's update path; its instance contract becomes the package's extension surface (ADR-0032, decided 2026-12-22) |
| 182 | **Lumen's packages and Literad's own app live in this repository as npm workspaces**, and Literad's app is the first consumer (ADR-0032, decided 2026-12-22) |
| 183 | **The packages are public on npm** (ADR-0032, decided 2026-12-22) |
| 184 | **The licence is MIT** (ADR-0032, decided 2026-12-22) |
| 185 | **The npm scope is `@velvet-tiger`.** The owner confirmed on 2026-12-22 that the npm organisation is ours. Packages there carry the copyright holder Velvet Tiger (ADR-0032, decided 2026-12-22) |
| 186 | **The patched Better Auth OAuth provider ships as a published fork** under the same scope, and Lumen depends on the fork. Consumers patch nothing (ADR-0019 decision 22, ADR-0032, decided 2026-12-22) |
| 187 | **Version 1.0 includes three extension points: web screens, external reference providers, and MCP tools with REST routes.** Nothing is published as 1.0 until all three are built (ADR-0032, decided 2026-12-22) |
| 188 | **ADR-0032's design and order of work are accepted**, including the new top-level folders `packages/` and `apps/`. The work is VEL-757 to VEL-765, with VEL-590 and VEL-591 (ADR-0032, decided 2026-12-22) |
| 189 | **The activity feed reads revisions, not the audit log.** A feed row is a revision the viewer can see. A viewer does not see a change made while its record was a draft, and the feed says how many are hidden. The port to main narrowed that count to follow ADR-0011: it leaves out a record that is still a draft, it covers the whole UTC days the window touches, and there is no count under a surface, person or agents filter, so a viewer cannot learn who made a hidden change, how, or at what time. Backfilled revisions, made by the system, are not activity and are left out (VEL-551, owner decision 2026-12-05, ADR-0013) |
| 190 | **The activity feed is a rail section, named Activity, shown in each workspace.** With no dates it shows the last seven days. A From or To day includes that whole day in the person's local time. A window may not be longer than a year, and paging keeps the first page's window (VEL-551, owner decision 2026-12-05) |
| 191 | **An agent is a change made through an API key or an MCP client.** The feed marks each agent change and names the person it acted for. An MCP client shows the name it has now, or its host when it has none. A deleted key or connection says so (VEL-551, owner decision 2026-12-05) |
| 192 | **Link changes are not in the feed.** The feed lists record revisions only. Link changes stay in each record's History panel and link history (VEL-581) until a later issue adds them (VEL-551, owner decision 2026-12-05) |
| 193 | **The feed has no MCP tool yet.** Agents cannot read the feed through MCP in this release. An `activity_list` tool is later work (VEL-551, owner decision 2026-12-05) |
| 194 | **An instance declares its own REST routes and MCP tools as operations**, and Lumen builds both from one declaration. An operation works in one workspace. Each write makes one `extension.changed` audit entry. Organisation-wide operations, jobs, webhooks, file downloads and idempotency keys are left out for now (ADR-0033, decided 2026-12-22) |
| 195 | **ADR-0001 and ADR-0007 are Literad's. Every other ADR up to 0033 is Lumen's**, with no change of number. The plan, the state tracker, `docs/context/product.md` and section 10 of the compliance design also move to `apps/literad/docs/`. The move is VEL-590 (decided 2026-12-22) |
| 196 | **An instance lists its own reference providers, and turns Kelpie on.** A provider gets a logger and a clock only, so it cannot store a secret. Lumen checks every answer, waits 10 seconds at most and limits searches. A reference outlives its provider, and turning Kelpie off deletes no key (ADR-0026 "Providers from an instance", decided 2026-12-22) |
| 197 | **An instance passes its own screens and record panels as React components, by key.** The server names a key and the web checks at sign-in that each has a component. The web package exports a small kit and types of its own. Buttons, form fields, a panel on the form and `If-Match` are left out for now (ADR-0034, decided 2026-12-23) |
| 198 | **Lumen works out a client's IP address itself.** It uses the network connection, and reads a proxy header only as `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` allow. Better Auth reads only the result (VEL-789, owner decision 2026-12-26) |
| 199 | **With an https `BETTER_AUTH_URL` and neither proxy setting, the server logs a warning and starts.** It does not refuse to start (VEL-789, owner decision 2026-12-26) |
| 200 | **Pushing a `v*` tag publishes the npm packages**, once every check passes, with no further approval. Only the owner pushes one. GitHub Actions signs in to npm by trusted publishing (VEL-516, owner decision 2026-12-28) |

### To decide

| # | Decision | Proposal |
|---|---|---|
| D2 | Auth library | Better Auth (user's suggestion). Pin the version at the start of L0 and check its Google, organization, API key and MCP/OAuth plugins work together |
| D4 | Hosting region | Open. Render Singapore, Fly.io Sydney, or another Australian host (§10) |
| D5 | Which agent writes need human approval | Policies and People (§9.1) |

## 13. Open questions

| # | Question |
|---|---|
| Q11 | Which Kelpie Cloud workspace or workspaces hold Nextrad's and Literad's external relationships, and does each Lumen workspace connect to its own? |

Q1 to Q10, Q12 and Q13 were answered on 2026-11-28. They became these decided items: Q1 → 2 and 11, Q2 → 3, Q3 → 4, Q4 → 5, Q5 → 6, Q6 → 7, Q7 → 8, Q8 → 9, Q9 → 10, Q10 → 12, Q12 → 13, Q13 → 14. D1 became decision 1, D6 became decision 15 and D3 became decision 21. Q11 is to be confirmed.
