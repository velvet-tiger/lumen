---
title: Compliance record types: design
description: The proposed shape of the core compliance record types (Framework, Obligation, Control, Evidence), their links, and the coverage view that shows audit readiness.
status: accepted
updated: 2026-12-05
type: Design
related:
  - ../plans/plan.md
  - ../adr/0006-one-generic-records-table.md
  - ../adr/0008-links-table-and-restricted-references.md
---

# Compliance record types: design

This is the design for VEL-566. It settles the shape of Lumen's compliance records before VEL-567 builds them and VEL-568 seeds them.

**Agreed by the owner on 2026-12-05.** §11 lists the decisions, which the plan's §12 records as decisions 122 to 132.

## 1. Goal

Lumen should answer three questions for an organisation:

1. What applies to us, and why?
2. What do we do about each item, and who owns that?
3. Can we prove it, today or on a given date?

**Lumen is a general product** (ADR-0020). The compliance types are core types that any instance can register. Core code names no workspace, law or standard. §3 to §9 describe core. §10 describes this instance, for Literad and Nextrad.

Examples in §3 to §9 use Australian privacy law and ISO/IEC 27001 because they are this instance's frameworks. They are examples only. A framework is a record a person creates, so core holds no list of them.

## 2. Summary

Four record types on the existing record engine (ADR-0006):

| Type | What it is |
|---|---|
| **Framework** | A law, standard or set of rules we measure ourselves against |
| **Obligation** | One thing a framework requires of us, and why it applies |
| **Control** | What we do about one or more obligations, with an owner |
| **Evidence** | Proof that a control works, with the date it was collected and the date it expires |

```
Framework  ◄── Part of ──  Obligation  ◄── Addresses ──  Control  ◄── Supports ──  Evidence
                                                            │                         │
                                                     Implemented by              Taken from
                                                            ▼                         ▼
                                                   Page, System, Vendor      System, Vendor, Page
```

The types connect through the existing `record_link` table (ADR-0008). There are no new tables. One new read, the coverage view (§7), works out which obligations are met. Two small engine additions are needed: a rule that sees a record's status and fields together (§4.2), and a review interval a record can set for itself (§4.3).

## 3. What every compliance type shares

- **Owner required.** A current Person in the record's own workspace (ADR-0031), as for every other type.
- **No classification.** The shared scale describes the data a Vendor, System or Page handles. It does not fit these types.
- **Attachments accepted.** Evidence needs them most.
- **Tags** work as on any record. They are also how an instance groups controls by theme, such as ISO 27001's organisational, people, physical and technological controls. Tags are data each workspace manages, so core fixes no themes.
- **"Applies to"** is a field on Framework, Obligation and Control. It lists one or more of the instance's contracting entities, the legal companies the record binds. The field holds a list of keys from the managed list, marked `x-lumen-contracting-entity` (ADR-0025).
- **Revisions, provenance, search, REST and MCP** come from the engine. An agent finds the types with `types_list` and `type_describe`.

## 4. The types

Fields marked * are required. The title is the record's name, so it is not a field.

### 4.1 Framework

| Part | Design |
|---|---|
| Title | Such as "Privacy Act 1988 and the APPs" or "ISO/IEC 27001:2022" |
| Statuses | `considering`, `in_scope`, `retired`. The list hides `retired` |
| kind* | `law`, `standard`, `contract`, `internal` |
| applies to* | One or more contracting entities |
| edition | Short text, such as "2022" |
| issuing body | Short text, such as "OAIC" or "ISO/IEC" |
| source address | Where the framework is published |
| target date | A date we aim to be ready by, such as a certification audit. The list can sort on it |
| Body | Why it applies to us and its scope, in our own words |
| Review interval | 12 months |

Core ships no Framework records. Each instance creates or seeds its own (§10 for this one).

### 4.2 Obligation

| Part | Design |
|---|---|
| Title | Such as "APP 8: Cross-border disclosure of personal information" |
| Statuses | `under_assessment`, `applies`, `not_applicable` |
| reference | The framework's own number, such as "APP 8" or "A.5.19". Short text |
| group | The heading it sits under, such as "Annex A.5 Organisational controls" or "Notifiable Data Breaches". The coverage view groups by it |
| applies to* | One or more contracting entities |
| applicability reason | Why it applies, or why it does not. Required when the status is `not_applicable`. Also the place to say why a contracting entity is left out of "applies to". ISO 27001 asks for a reason for each excluded control |
| source address | A link to the source or its guidance, such as the OAIC's page for the APP |
| Body | What it requires, in our own words |
| Review interval | 12 months |

Rules:

- An Obligation is expected to have exactly one "Part of" link to a Framework. A link can only be made once the record exists, so create does not check it. This is the same limit as a System's Projects (decision 47). An Obligation with no Framework is a gap for the needs-attention view (VEL-539).
- An obligation that binds several contracting entities is one record that lists them. It is not entered once for each.
- A contract clause is an Obligation under a Framework of kind `contract`. Its body and source address name the contract. There is no link to the other party. Customers and partners live in Kelpie, not Lumen (plan §8), so a link to a Vendor would cover only supplier contracts. A link to a Kelpie reference can follow once those exist (VEL-557).
- Many standards are copyright. An Obligation holds the framework's number, a short title and the instance's own wording. It never holds a copyright standard's text. For public law it links to the source and does not restate it.
- `group` is free text. The coverage view groups by it after trimming spaces and ignoring case, so "Annex A.5" and "annex a.5 " land together. A different spelling still makes a second group.

**Engine addition: a rule on status and fields together.** The engine checks a type's fields on their own (`checkFields` in `recordRules.ts`), and an update re-checks them only when the fields change. So "reason required when `not_applicable`" cannot be enforced today: an update that changes only the status would pass. VEL-567 adds an optional type hook that receives the status and the fields, and runs on every create and every update. Obligation uses it for the reason. Evidence uses it for its dates (§4.4).

### 4.3 Control

| Part | Design |
|---|---|
| Title | Such as "Yearly due-diligence review of every vendor that holds personal information" |
| Statuses | `planned`, `in_place`, `needs_work`, `retired`. The list hides `retired` |
| applies to* | One or more contracting entities |
| how we check | How we know the control works. Multi-line text |
| evidence every | How often fresh evidence is needed, in whole months. Optional. When set, it shortens how long evidence counts for this control (§7.2) |
| warn before | How many days before its evidence runs out the control shows as "Expiring soon". Optional, 1 to 365. Left out: 60 days. A certificate that takes months to renew needs a long warning; a monthly check needs a short one |
| review every | How often the control itself is reviewed, in whole months. Optional, 1 to 60. Left out: 12 months, the type's default |
| Body | What we do |
| Review interval | The control's `review every`. See below |

**Per-record review intervals are an engine addition.** Today the review interval belongs to the type (`reviewIntervalMonths`), and a new record's review date is its creation date plus that interval. A Control needs its own. VEL-567 lets a type name one of its fields as the record's review interval. The engine then uses that field's value, when set, wherever it uses the type's interval today: on create, and when a record is marked reviewed (`record_verify`, plan §9.1). A person can still set the review date by hand, as on any record.

A control can be something Lumen already holds, in any instance. The systems list is an asset register. The audit log is a logging control. The access-review export is an access-review control. Each gets a Control record with an "Implemented by" link to the Page, System or Vendor that carries it out.

### 4.4 Evidence

| Part | Design |
|---|---|
| Title | Such as "Access review, Q4 2026" |
| Statuses | `current`, `superseded`. The list hides `superseded` |
| kind | Optional: `document`, `report`, `export`, `screenshot`, `certificate`, `test_result`, `attestation` |
| collected on* | The date the evidence was produced. Not in the future |
| expires on* | The last date it counts as proof. On or after the collection date. For a certificate, its own expiry. Otherwise the date the owner judges it goes stale |
| period start, period end | The period it covers, when it covers one, such as a quarter's access review. The end cannot be before the start |
| source address | Where the original lives, when it is not attached |
| Body | What it shows |
| Files | Attachments on the record (ADR-0023) |
| Review interval | 12 months, as for every type. The review date is not the expiry |

Rules:

- **The expiry is its own required field, not the review date.** The review date can be cleared, and it starts from the day the record was created. Marking a record reviewed (`record_verify`, plan §9.1) moves it forward. None of that may change whether old evidence still counts. The coverage view reads `expires on` only.
- **"Expired" is worked out from the date.** It is never a status, so no job has to keep a status in step with the calendar.
- The list opens soonest expiry first (`expires on`, a sortable date field) and shows the collection and expiry dates.
- **Evidence never holds secrets, credentials or any data the instance's rules keep out of Lumen** (for this instance: patient data and HR data), in the body or in a file. A screenshot or an export is the likely way one slips in. The content guardrails (VEL-548) and the virus scan (VEL-574) apply. Until they exist, the type's description says so, for people and agents.

## 5. Links

Declared by the source type in the type registry (ADR-0008). A kind may target several types, as System's `depends_on` does. Two records have at most one link of each kind. A link's note, up to 500 characters, says how the two relate.

| From | Kind | Label | To | Label on the far end |
|---|---|---|---|---|
| Obligation | `part_of` | Part of | Framework | Obligations |
| Control | `addresses` | Addresses | Obligation | Controls |
| Control | `implemented_by` | Implemented by | Page, System, Vendor | Implements controls |
| Evidence | `supports` | Supports | Control | Evidence |
| Evidence | `taken_from` | Taken from | System, Vendor, Page | Evidence |

No link is called "Applies to", so it never clashes with the "applies to" field.

How the two "several" cases work:

- **One control covers several obligations** with one "Addresses" link to each. For example, one vendor-review control can address APP 8, APP 11 and ISO 27001 A.5.19 to A.5.22.
- **One piece of evidence supports several controls** with one "Supports" link to each. Each control judges it by its own `evidence every` (§7.2).

Link changes do not change a record's revision. Each is kept in the link history with its provenance (ADR-0018).

Nothing in the links table stops an Obligation from having two "Part of" links. The coverage view then lists it under each Framework.

## 6. Workspaces

Compliance records may sit in any workspace, like every type. Core does not fix one. Links cross workspaces, so a control in one workspace can link to a System in another.

The coverage view starts from one Framework and finds its obligations by their "Part of" links, in every workspace the reader can reach. It follows their controls and evidence the same way. A linked record in a workspace the reader cannot reach shows as a restricted reference (decision 30): the workspace only, with no id, type or status. Such a record never counts towards "Met" (§7.3). So an instance gets the fullest view by keeping its compliance records where its compliance people can all read them. §10 names the workspace for this instance.

## 7. "Ready for an audit": the coverage view

The view opens from a Framework. When the instance has more than one contracting entity, the reader picks one. The reader may also set an **as-at date**, such as the last day of an audit period. It defaults to today.

The view covers current records only. Archived Obligations, Controls and Evidence do not count. A `retired` Framework has no coverage view.

### 7.1 Applicability first

Each obligation is first sorted by whether it applies. Only an obligation that applies gets a readiness state.

| Applicability | When |
|---|---|
| Not applicable | Status `not_applicable`. The reason shows beside it |
| Not for this contracting entity | Its "applies to" does not list the chosen one. The applicability reason shows beside it |
| Under assessment | Status `under_assessment` |
| Applies | Status `applies`, and "applies to" lists the chosen contracting entity |

### 7.2 Which evidence counts for a control

For one control, on the as-at date, an Evidence record **counts** when all of these hold:

- its status is `current`, and it is not archived
- its collection date is on or before the as-at date
- the as-at date is on or before its **end date for this control**: the earlier of `expires on` and, when the control sets `evidence every`, the collection date plus that many months

A control is **evidenced** when at least one Evidence record counts for it. One expired item does not undo another that still counts.

### 7.3 Readiness state of an obligation that applies

A control is **relevant** when it addresses the obligation, its "applies to" lists the chosen contracting entity, and it is not `retired` or archived.

The obligation takes the first state in this table that fits, top to bottom:

| State | When |
|---|---|
| Met | A relevant control is `in_place` and evidenced, and its latest end date is further from the as-at date than its `warn before` |
| Expiring soon | A relevant control is `in_place` and evidenced, and for every such control the latest end date is within its `warn before` |
| Evidence expired | A relevant `in_place` control had Evidence that counted at some earlier date, and none counts now |
| No evidence | A relevant control is `in_place`, and none has ever had Evidence that counted |
| Control not in place | Relevant controls exist, and none is `in_place` |
| Cannot confirm | No visible relevant control, and at least one control that addresses it is a restricted reference |
| Gap | No control addresses it |

Rules:

- **The best control decides.** An obligation needs one working control, so the state comes from its best relevant control.
- **A `needs_work` control beside a working one** does not stop "Met". The row carries a "needs work" marker, so a known weakness is not hidden (§11, question 5).
- **Restricted references.** They carry no id, so the view cannot tell whether two of them are the same control. It shows, for each obligation, how many restricted references address it. It does not total them across obligations.
- **Ordering.** Groups and then obligations sort by reference in natural order, so "A.5.9" comes before "A.5.10".

### 7.4 The framework verdict

At the top, the view shows a count for each state and one verdict:

- **Ready** when every obligation is Not applicable, Not for this contracting entity, Met or Expiring soon.
- **Not ready** otherwise, with the count of obligations that stop it.

Each row opens the obligation, where the Links panel shows its controls and their evidence. The view exports to CSV, like the compliance-readiness views (VEL-540). The CSV lists each obligation's state, its relevant controls, and for each control the evidence that counts, with collection date, end date and period.

The warning window belongs to each control (`warn before`, §4.3), with 60 days when it is left out.

### 7.5 One new read

The states come from a pure function over the obligations, controls, evidence and links the caller can see, plus the as-at date. A service runs it. Per the rule that the UI and agents share one API, it is offered three ways:

- REST: a read keyed on the framework, with the contracting entity and the as-at date
- MCP: one read tool over the same service
- UI: the coverage screen

VEL-567 says the build should need no new routes or tools, and to record why if it does. This is the why: coverage is a join across four types and three link kinds, and no generic record list can produce it. It adds no table and no write.

## 8. Other screens

- An instance registers the four types in `apps/literad/src/server/recordTypes.ts` and gives them rail sections in one Compliance group in `apps/literad/src/server/sections.ts`. An instance that wants no compliance records leaves them out, and the coverage read then has nothing to serve.
- The types get the generic list, detail and edit screens, with no type-specific screen code (VEL-532).
- The needs-attention view (VEL-539, not built yet) shows:
  - Evidence whose `expires on` is past, or within the longest `warn before` of the `in_place` controls it supports (60 days when it supports none). The view reads that field, as it reads a Vendor's renewal date
  - a Control whose review date is past, through the review queue
  - an Obligation with no Framework
  - a Control that addresses no obligation in an `in_scope` or `considering` Framework

## 9. What stays out

| Item | Why |
|---|---|
| A built-in list of frameworks, laws, standards or control themes | Core is general. Frameworks are records each instance creates. Themes are tags |
| How the list of contracting entities is held | Settled by ADR-0025 (VEL-601), which Vendor and Page already use. This design only reads the list |
| Credentialing of individual people | Not a company obligation register. For this instance it belongs in the Literad product (decision 9) |
| A risk register | Several frameworks need one, ISO 27001 clause 6.1 among them. It is a type of its own and gets its own ticket |
| Incidents, audits and audit findings | Not needed to start. Later types if a programme begins |
| A Statement of Applicability document | The coverage view and its CSV hold the same facts. A formatted export can follow |
| The text of a copyright standard | Numbers, short titles and the instance's own wording only |
| Secrets, credentials and data the instance keeps out of Lumen | Never in Lumen |
| Approval of policy changes | Decision D5 and VEL-569 |
| Legal advice on what applies | The organisation decides applicability. Lumen records the answer and the reason |

## 10. This instance: Literad and Nextrad

These are choices for this instance only. They live in `apps/literad/src/` and in seeded content, never in core.

- **Contracting entities.** Literad and Nextrad, created by `make seed` as starter entries in the managed list (ADR-0025). Each is its own APP entity (decision 11).
- **Workspace.** All compliance records sit in Company.
- **Frameworks to seed (VEL-568).** The Privacy Act 1988 and the APPs, with the Notifiable Data Breaches scheme as a group inside it. Vendor due diligence (kind `internal`). ISO/IEC 27001:2022. "Contracts" (kind `contract`) for clauses that bind us.
- **Control themes.** Company tags for ISO 27001's four themes, if wanted.
- **Sources.** ISO 27001 by number, short title and our own wording. The APPs by link to the OAIC's guidance.
- **Out of scope.** Clinical credentialing (AHPRA and similar) belongs in Literad (decision 9). No patient data or HR data in evidence.
- **No programme yet.** No compliance programme is under way (plan §5.6, decision 9). These records let one start without rework.

## 11. Decisions

The owner agreed this design on 2026-12-05. The plan's §12 records each item as decisions 122 to 132.

Core:

| # | Decision |
|---|---|
| 1 | Framework is its own type (§4.1) |
| 2 | An obligation for several contracting entities is one record that lists them (§4.2) |
| 3 | Evidence carries its own required expiry date, apart from the review date (§4.4) |
| 4 | One working, evidenced control is enough for "Met" (§7.3) |
| 5 | The warning window belongs to each control, with 60 days when left out (§4.3, §7.3) |
| 6 | The review interval belongs to each control, with 12 months when left out. A type may name a field as its records' review interval (§4.3) |
| 7 | A `needs_work` control beside a working one still allows "Met", with a marker on the row (§7.3) |
| 8 | VEL-567 adds a type hook that checks status and fields together (§4.2) |
| 9 | A risk register is out of scope for now, with its own ticket (§9) |
| 10 | The coverage view is one new read, with a REST route and an MCP tool (§7.5) |

This instance:

| # | Decision |
|---|---|
| 11 | Compliance records sit in Company. The Notifiable Data Breaches scheme is a group inside the Privacy Act framework, not a Framework of its own (§10) |

## 12. Assumptions and gaps

- ISO 27001 control numbers and its four themes are from memory. Check them against the standard before anyone relies on them.
- The needs-attention view (VEL-539) and the content guardrails (VEL-548) are not built. This design assumes the first can read a type's date field, as it will for a Vendor's renewal date, and the second checks every write.
- `record_verify` (plan §9.1) is not built. §4.4 assumes it moves the review date, as the plan says.
- The generic list filters by status, tag and title only. It cannot filter obligations by framework. The coverage view and the Framework's Links panel cover that need.
- The as-at date judges evidence by its dates only. It does not rebuild what the records said on that date. A control that was `planned` then and is `in_place` now shows as in place.
- The design has not been checked against a real audit or by a privacy or ISO 27001 practitioner.
- "Applies to" uses the managed list of contracting entities from ADR-0025 (VEL-601). Vendor and Page already hold lists of its keys, and `both` is gone.

## 13. What follows

1. VEL-567 builds the two engine additions (the status and fields hook, and the per-record review interval), the four compliance types, their links and the coverage view. It tests them against the fixture instance as well as this one.
2. VEL-568 seeds this instance's Frameworks and Obligations, and links them to the controls Lumen already has.

### Where it landed

VEL-567 built the engine additions, the four types and the coverage view. The rules are in `packages/server/src/compliance/coverage.ts` and the screen in `packages/web/src/compliance/`. These points differ from, or add to, the design above:

- The issue text expected no new routes; §7.5 records why the view needs one. It is `GET /v1/workspaces/:slug/records/:id/coverage`, with the `framework_coverage` MCP tool over the same service.
- An obligation of the framework that the reader cannot reach is counted on the framework, and it stops "Ready".
- Archived records the reader can open never count. A restricted control counts towards "Cannot confirm" even when it is archived, because a restricted reference carries no archive state (decision 30). The same holds for a restricted obligation.
- The read bounds count only links from records the caller can read. Restricted references are counted per obligation, so another workspace cannot push a framework past a bound.
- Evidence may carry a collection date one day after the UTC date. Lumen has no time zone setting, and Australia is ahead of UTC.
- A visible control that addresses the obligation but is not relevant, with no restricted control, gives "Gap".
- An archived Framework, like a retired one, has no coverage view.
