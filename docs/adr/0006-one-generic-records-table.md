---
title: "ADR-0006: One generic records table, with typed fields checked in code"
status: accepted
date: 2026-11-29
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0006: One generic records table, with typed fields checked in code

## Status

Accepted. The owner chose "One generic table" on VEL-525 (D3) on 2026-11-28. Recorded here with the VEL-526 plan.

## Context

Lumen stores several kinds of record: Page, Vendor, Project, System and Person in v1, and compliance types later (plan §5). Every record has the same envelope: workspace, type, title, slug, status, owner, tags (then called capabilities, ADR-0009), markdown body, typed fields, classification, review date, revision number and timestamps (plan §4). Types differ only in their typed fields and their allowed links.

Plan §5.1 offered two shapes. One table for every type, with the typed fields in JSON. Or one table per type.

## Decision

- **One `record` table.** It has a `type` column, a JSONB `fields` column and a markdown `body`, alongside the envelope columns.
- **A type registry in code.** Each type declares its fields as a Zod schema, its allowed statuses, its default review interval, whether it has a classification, and its allowed links. Every write checks `fields` against the schema. Types are not listed in the database, the same as audit actions (ADR-0004).
- **Adding a type is a code change.** It needs no new table, routes or MCP tools.
- **The database still checks what it can.** The envelope columns have real types and CHECK constraints. Links get their own table with foreign keys (plan §5.4, VEL-528), not ids inside JSON.
- **Fields we filter on get indexes.** Envelope columns are indexed directly. A typed field we filter on, such as a vendor's renewal date, gets an expression index when its type is built.

## Consequences

### Positive

- Search, revisions, links, review dates and permissions are written once for every type.
- Agents get one set of tools that works for every type, and discover each type's fields at run time.
- The registry is the one source for validation, the OpenAPI document (VEL-531) and MCP tool descriptions (L2).

### Negative

- The database does not check typed fields. A write that skips the service could store fields that break their schema.
- Queries on typed fields need JSON operators and expression indexes.

### Risks

- A change to a type's schema can leave stored records that no longer match it. The service reads fields back through the schema and fails loudly on a mismatch, so this shows up at once. A schema change that breaks stored records needs a data migration in the same change.

## Alternatives considered

### A table per type

Simpler to query and stricter at the database. Each new type would need new tables, routes and MCP tools. Compliance types are still to be designed (VEL-566), and more will follow, so this cost would repeat.

## References

- Plan §4, §5.1, §5.4 and §12 decision 21
- VEL-525 (D3), VEL-526 (record engine)
