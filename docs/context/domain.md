---
title: Domain terms
description: The terms Lumen uses. Use these names in code, the API, MCP tools and docs. Do not invent others.
status: active
updated: 2026-12-23
type: Context
related:
  - product.md
---

# Domain terms

Use these names in code, the API, MCP tools and docs. If a concept is missing, add it here before naming it in code.

## People and access

| Term | Meaning |
|---|---|
| **Platform account** | A login. One per person, shared across all workspaces. Signs in with Google Workspace. Not the same as a Person |
| **Platform admin** | Creates workspaces and invites accounts. Gets no access to a workspace's content by it |
| **Member** | A platform account with no platform admin rights. What it can see comes from its workspace roles |
| **Workspace** | The data boundary. Every record belongs to exactly one. An app chooses which it starts with |
| **Workspace role** | Owner, editor or viewer, for one workspace |
| **API key** | A credential that belongs to a person and acts for them in each workspace they are in. It has the lower of its own role, editor or viewer, and theirs there (ADR-0015) |
| **Connection** | One approval of an MCP client by a person: the workspaces they ticked, and read or write access. The UI calls it a connected app (ADR-0019) |
| **OAuth grant** | What a connection's tokens act as. It is for that person only |
| **Surface** | Where a change came from: UI, API, MCP, or CLI for the `lumen` command. A CLI change has the actor **operator**, with no account |
| **Audit log** | The append-only record of security events and every write, kept for at least 7 years (ADR-0004) |
| **Access review** | A periodic check of who and what can reach each workspace, from an export of members, keys and grants |

## Content

| Term | Meaning |
|---|---|
| **Record** | Any item of content. Every record has the same envelope: id, workspace, type, title, slug, status, owner, tags, markdown body, typed fields, classification, review date, revision number, timestamps |
| **Type** | What kind of record it is. Declared in code in the type registry |
| **Type registry** | The single place each type declares its fields, statuses, review interval and allowed links. Validation, the OpenAPI document and MCP tool descriptions come from it |
| **Page** | A handbook page. Pages nest into the handbook tree. A page has a kind: policy, procedure, guide or reference |
| **Vendor** | A system or service provider the organisation buys from or outsources to |
| **Contract** | One contract with a Vendor, signed by one contracting entity. It links to one Vendor with "For" |
| **Project** | Something the organisation runs or operates |
| **System** | Something the organisation builds and deploys for a Project |
| **Person** | One of the organisation's own people. Lives in one workspace, like any record. A record's owner is always a current Person in the same workspace (ADR-0031) |
| **Tag** | An area of the business, such as HR, IT or Software engineering, used to group records. Each workspace has its own list. A record can have several. Called a capability until VEL-529 (decision 32) |
| **Classification** | How sensitive a record's data is: none, internal, personal information, health information |
| **Contracting entity** | A legal entity on a contract or policy. A Vendor or policy names one or more. A platform admin keeps the list (ADR-0025) |
| **APP entity** | An organisation the Australian Privacy Principles apply to |
| **Link** | A named relation between two records, such as System "belongs to" Project. Links may cross workspaces |
| **Restricted reference** | What a person sees for a linked record in a workspace they can't reach: the workspace name, nothing else |
| **Attachment** | A file on a record |
| **External reference** | A pointer from a record to an item in an outside system, with a cached snapshot: name, summary, link and status. An item the system no longer has is marked gone (ADR-0026) |
| **Provider** | The code that knows one outside system: its object types, how to read an item, and how to read a pasted id or address. Kelpie's is in core. An instance may add its own |

## Change and upkeep

| Term | Meaning |
|---|---|
| **Revision** | One saved change to a record, with actor, surface, change summary and sources |
| **Source** | Where a fact came from: a URL, file path or ticket id |
| **Expected revision** | The revision a write was based on. A write against an older revision fails |
| **Review date** | When a record should next be checked. Each type has a default interval |
| **Verify** | Mark a record as checked and still correct, which sets the next review date |
| **Needs attention** | Records past review, renewals due, vendor reviews due and certifications expiring. The UI's name for it |
| **Review queue** | The same list, as agents see it through the `review_queue` MCP tool |
| **Proposal** | An agent's change held for a person's approval. Not built yet (VEL-569) |
| **Guardrails** | Checks on every write that refuse secrets and likely patient identifiers. Not built yet (VEL-548) |

## Apps and instances

| Term | Meaning |
|---|---|
| **Core** | Lumen's packages. It names no organisation |
| **App** | One organisation's deployment of Lumen: its instance, and entry files that pass it to core. Literad's is `apps/literad/` |
| **Instance** | The values and code an app passes to core: workspaces, record types, menu, brand and anything of its own (ADR-0032) |
| **Extension** | A set of an instance's own operations, under one namespace (ADR-0033) |
| **Operation** | One thing an extension does. Core builds its REST route, and its MCP tool if it asks for one |
| **Rail** | The app's menu: its sections and groups, in order |
| **Section** | One entry in the rail. It shows a type's records, search, settings, the activity feed or a screen |
| **Screen** | A page of the instance's own, shown by a section (ADR-0034, proposed) |
| **Panel** | A part of the instance's own on a record's page, placed by the type's layout (ADR-0034, proposed) |

## Kelpie

| Term | Meaning |
|---|---|
| **Kelpie** | A CRM that holds external people, companies and relationships. Lumen reads Kelpie Cloud, when an instance turns it on |
| **Kelpie connection** | One Lumen workspace's link to one Kelpie workspace, with an encrypted Kelpie API key |
| **Kelpie reference** | A pointer from a Lumen record to a Kelpie record, with a cached name, summary and link, and for a deal, opportunity or partnership its pipeline stage label (VEL-560). An external reference whose provider is Kelpie. The plan also calls it a KelpieRef |

In Kelpie, a Person links to a Company only through a **Position**, which holds the title. A **Deal** is the sales pipeline and an **Opportunity** is a non-sales chance. Keep Kelpie's terms when talking about Kelpie objects.

## Compliance

| Term | Meaning |
|---|---|
| **Framework** | A law, standard or set of rules the organisation measures itself against, such as a privacy law or ISO 27001. People create each one as a record |
| **Obligation** | One thing a framework requires, and why it applies |
| **Control** | What the organisation does about one or more obligations, with an owner, a warning window and a review interval |
| **Evidence** | Proof a control works, with a collection date and its own expiry date |
| **Coverage view** | For one Framework and one contracting entity: which obligations are met, expiring, missing evidence, gaps or not applicable |

Designed in VEL-566 ([`../architecture/compliance-design.md`](../architecture/compliance-design.md)). Built in VEL-567: the four types, their links and the coverage view, in the UI, the REST API and the `framework_coverage` MCP tool.
