---
title: "ADR-0010: Record types declare their list sorts and columns"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - ../plans/plan.md
  - ../plans/state-tracker.md
---

# ADR-0010: Record types declare their list sorts and columns

## Status

Accepted. The owner approved the LIT-28 plan on 2026-11-30, with the decisions in plan §12 (decisions 42 to 45).

## Context

The vendor list must open on "renewal soonest" and show when each vendor renews (LIT-28). Lists sorted only by last update, title and review date, which every record has. They showed only envelope columns. The renewal date is a typed field in `record.fields` (ADR-0006).

Other types will need the same. A System may sort on its last restore test, and a Page on its review date. Hard-coding one vendor sort into the engine would add a special case for each type.

## Decision

- **A type names the date fields a list may sort on** (`sortableDateFields`). Each becomes a sort called `field:<key>`, beside the built-in `updated`, `title` and `review_by`. A field sort orders by the field's text with the "C" collation, soonest first, records with no value last, and ties broken on the id. Dates are stored as `YYYY-MM-DD`, so this orders them as dates.
- **A type names its default sort** (`defaultSort`). It is used when a person has saved no default. Left out, it is `updated`.
- **A type names fields shown as list columns** (`listColumns`). Each must be a top-level field with one value. The UI shows them after the owner, through the same display code as the record page.
- **The registry checks all three when it is built.** A sortable field must be a top-level date field. A default field sort must name one of them. A column must be a top-level single-value field. A mistake fails at start-up.
- **The list route and service accept a field sort only with a type filter**, and only for a field that type declares. Anything else is refused with `invalid_input` on `sort`. The key is passed to SQL as a parameter, never spliced in.
- **A cursor for a field sort holds the field and the last date**, so a cursor from another field or another order is refused (`invalid_cursor`).
- **The types API gives the three values**, so the UI and agents read them at run time. The UI drops a saved sort the type no longer offers and uses the type's default.
- **Indexes for fields the needs-attention view will read are partial expression indexes per type**, hand-written in a migration. Migration 0012 adds the vendor renewal date and the vendor's earliest certification expiry, the second through an immutable SQL function.

## Consequences

### Positive

- A new type gets its own list order and columns with no screen or route code.
- Agents can discover a type's sorts from `type_describe`.

### Negative

- The list query passes the field name as a parameter, so Postgres cannot match it to an expression index. The list sort scans the workspace's records of the type. At Lumen's size this costs nothing. The indexes serve queries that name the field in the SQL, such as the needs-attention view (LIT-33).
- Only top-level date fields can be sorted on. A date inside a list of rows, such as a certification's expiry, needs its own index and query.

### Risks

- A type that renames a sortable field breaks saved cursors and saved defaults for it. Cursors are refused and saved defaults fall back to the type's default, so nothing is lost.

## Alternatives considered

### A fixed `renewal_date` sort in the engine

Quicker. It ties one type's field to the generic engine, and the next type would add another.

### Generated columns per sortable field

Stricter, and indexable by the list query itself. Each type would need a migration that adds columns to the shared `record` table, which ADR-0006 set out to avoid.

## References

- Plan §5.1 (the generic table and its indexes), §5.3 (Vendor), §5.6 (compliance readiness)
- `src/server/records/recordSorts.ts`, `src/server/records/recordTypes.ts`, `src/server/db/recordReads.ts`
- `src/server/db/migrations/0012_vendor_indexes.sql`
