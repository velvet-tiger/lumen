---
title: Lumen at Literad and Nextrad
description: Who uses Literad's Lumen, what it holds and does not hold, and its workspaces.
status: active
updated: 2026-12-23
type: Context
related:
  - plans/plan.md
  - ../../../docs/context/product.md
  - ../../../docs/context/domain.md
---

# Lumen at Literad and Nextrad

Literad and Nextrad use Lumen as their internal context layer. It holds what the company knows about itself: the handbook, the vendors it buys from, the projects it runs, the systems it builds, and its people.

[Lumen's own product page](../../../docs/context/product.md) says what Lumen is and holds the rules every change must follow. This page has what is particular to Literad and Nextrad.

The detail is in the plan. This page is the short version.

## Who it is for

- About 5 staff at first, across Literad and Nextrad.
- Agents working for those staff, and scheduled agents that keep the content current.

Literad and Nextrad are separate legal entities. There is no parent entity.

## What it holds

| Lumen holds | It does not hold |
|---|---|
| The company handbook (Lumen's is canonical) | Patient data or clinical captures |
| Vendors, with contracts and due diligence | Secrets, credentials or API keys |
| Projects and the systems built for them | HR data: pay, leave, performance. That is in Xero |
| Internal people, as a directory | External people and companies. Those are in Kelpie Cloud |
| Compliance obligations, controls and evidence | Operational data of the Literad product |

Lumen is not part of the Literad product. Literad's operators never see it.

## Rules of our own

These add to Lumen's rules.

- **HR data lives in Xero.** It never goes into Lumen.
- **Kelpie owns external people and companies.** A record points at a Kelpie item and keeps only a small cached snapshot.
- **Build ready for compliance.** No programme is running yet. Design for the Privacy Act and APPs, vendor due diligence and ISO 27001 (plan §5.6). [`compliance.md`](compliance.md) has our choices.

## Workspaces

Three to start: **Company**, **Nextrad** and **Literad**. Records can link across them. See the plan's §3.

## Where to read more

| Topic | Plan section |
|---|---|
| Accounts, workspaces and roles | §3 |
| Record types and their fields | §5 |
| Compliance readiness | §5.6 |
| UI, REST and MCP | §7 |
| Kelpie integration | §8 |
| Built for agents | §9 |
| Stack and hosting | §10 |
| Phases L0 to L4 | §11 |
| Decisions and open questions | §12, §13 |
