---
title: Domain terms
description: The terms Lumen uses. Use these names in code, the API, MCP tools and docs. Do not invent others.
status: active
updated: 2026-12-15
type: Context
related:
  - ../plans/plan.md
---

# Domain terms

Use these names in code, the API, MCP tools and docs. If a concept is missing, add it here before naming it in code.

## People and access

| Term | Meaning |
|---|---|
| **Platform account** | A login. One per person, shared across all workspaces. Signs in with Google Workspace. Not the same as a Person |
| **Platform admin** | Creates workspaces and invites accounts. Holds the one break-glass passkey |
| **Member** | A platform account with no platform admin rights. What it can see comes from its workspace roles |
| **Workspace** | The data boundary. Every record belongs to exactly one. Three to start: Company, Nextrad, Literad. Not to be confused with the Literad working folder on the maintainer's machine |
| **Workspace role** | Owner, editor or viewer, for one workspace |
| **API key** | A credential owned by a workspace, not a person, with a role and optional scopes (limits on what it may do). For scripts and scheduled agents |
| **OAuth grant** | A person's approval for an MCP client to act as them in one or more workspaces |
| **Surface** | Where a change came from: UI, API or MCP |
| **Audit log** | The append-only record of security events and every write, kept for 7 years |
| **Access review** | A periodic check of who and what can reach each workspace, from an export of members, keys and grants |

## Content

| Term | Meaning |
|---|---|
| **Record** | Any item of content. Every record has the same envelope: id, workspace, type, title, slug, status, owner, tags, markdown body, typed fields, classification, review date, revision number, timestamps |
| **Type** | What kind of record it is. Declared in code in the type registry |
| **Type registry** | The single place each type declares its fields, statuses, review interval and allowed links. Validation, the OpenAPI document and MCP tool descriptions come from it |
| **Page** | A handbook page. Pages nest into the handbook tree. A page has a kind: policy, procedure, guide or reference |
| **Vendor** | A system or service provider we buy from or outsource to |
| **Project** | Something we run or operate |
| **System** | Something we build and deploy for a Project |
| **Person** | One of our internal people. Lives in one workspace, like any record. A record's owner is always a current Person in the same workspace (ADR-0031) |
| **Tag** | An area of the business, such as HR, IT or Software engineering, used to group records. Each workspace has its own list. A record can have several. Called a capability until VEL-529 (decision 32) |
| **Classification** | How sensitive a record's data is: none, internal, personal information, health information |
| **Contracting entity** | A legal entity on a contract or policy, such as Literad or Nextrad. A Vendor or policy names one or more. A platform admin keeps the list (ADR-0025) |
| **APP entity** | An organisation the Australian Privacy Principles apply to. Literad and Nextrad are each one |
| **Link** | A named relation between two records, such as System "belongs to" Project. Links may cross workspaces |
| **Restricted reference** | What a person sees for a linked record in a workspace they can't reach: the workspace name, nothing else |
| **Attachment** | A file on a record |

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
| **Proposal** | An agent's change held for a person's approval (phase L4) |
| **Guardrails** | Checks on every write that refuse secrets and likely patient identifiers |

## Kelpie

| Term | Meaning |
|---|---|
| **Kelpie** | The CRM that holds external people, companies and relationships. Lumen uses Kelpie Cloud |
| **Kelpie connection** | One Lumen workspace's link to one Kelpie workspace, with an encrypted Kelpie API key |
| **Kelpie reference** | A pointer from a Lumen record to a Kelpie record, with a cached name, summary and link, and for a deal, opportunity or partnership its pipeline stage label (VEL-560). The plan also calls it a KelpieRef |

In Kelpie, a Person links to a Company only through a **Position**, which holds the title. A **Deal** is the sales pipeline and an **Opportunity** is a non-sales chance. Keep Kelpie's terms when talking about Kelpie objects.

## Compliance (phase L4)

| Term | Meaning |
|---|---|
| **Framework** | A law, standard or set of rules we measure ourselves against, such as the Privacy Act or ISO 27001. Each instance creates its own |
| **Obligation** | One thing a framework requires of us, and why it applies, such as an Australian Privacy Principle or an ISO 27001 control |
| **Control** | What we do about one or more obligations, with an owner, a warning window and a review interval |
| **Evidence** | Proof a control works, with a collection date and its own expiry date |
| **Coverage view** | For one Framework and one contracting entity: which obligations are met, expiring, missing evidence, gaps or not applicable |

Designed in VEL-566 ([`../architecture/compliance-design.md`](../architecture/compliance-design.md)). Built in VEL-567: the four types, their links and the coverage view, in the UI, the REST API and the `framework_coverage` MCP tool. This instance's frameworks and obligations are not seeded yet (VEL-568).
