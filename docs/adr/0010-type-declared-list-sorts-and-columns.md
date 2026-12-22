---
title: "ADR-0010: Record types declare their list sorts and columns"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0010: Record types declare their list sorts and columns

## Status

Accepted. The owner approved the VEL-534 plan on 2026-11-30, with the decisions in plan §12 (decisions 42 to 46).

## Context

The vendor list must open on "renewal soonest" and show when each vendor renews (VEL-534). Lists sorted only by last update, title and review date, which every record has. They showed only envelope columns. The renewal date is a typed field in `record.fields` (ADR-0006).

Other types will need the same. A System may sort on its last restore test, and a Page on its review date. Hard-coding one vendor sort into the engine would add a special case for each type.

## Decision

- **A type names the date fields a list may sort on** (`sortableDateFields`). Each becomes a sort called `field:<key>`, beside the built-in `updated`, `title` and `review_by`. A field sort orders by the field's text with the "C" collation, soonest first, records with no value last, and ties broken on the id. Dates are stored as `YYYY-MM-DD`, so this orders them as dates.
- **A type names its default sort** (`defaultSort`). Left out, it is `updated`. The API uses it for a list with a type filter and no `sort`, so an agent and the UI see the same order. With no type filter the default is `updated`. The UI sends it when a person has saved no default. A cursor is checked against the resolved sort, so a cursor from the default order cannot start a page in another one.
- **A type names fields shown as list columns** (`listColumns`). Each must be a top-level field with one value. The UI shows them after the owner, through the same display code as the record page.
- **A type names statuses its list leaves out unless asked** (`hiddenStatuses`, decision 46). With a type filter and no status filter, the list route and service leave them out. `includeHidden=true` brings them back, and a filter on a status shows that status either way. `includeHidden=true` without a type filter is refused with `invalid_input`, as a field sort is; `false` asks for nothing, so it is accepted. The cursor needs no change: the filter only narrows the rows. The UI shows a "Show ended" checkbox, named from the hidden statuses, only for a type that hides one, and saves it with the other defaults. It is disabled while the status filter names a hidden status, and an empty list says which statuses are hidden and how to show them. Vendor hides `ended`, because an ended vendor keeps its last renewal date and would otherwise sort first.
- **The registry checks all of these when it is built.** A hidden status must be one of the type's statuses, with no repeats, and at least one status must stay in the list. A sortable field must be a top-level date field. A default field sort must name one of them. A column must be a top-level single-value field. A mistake fails at start-up.
- **The list route and service accept a field sort only with a type filter**, and only for a field that type declares. Anything else is refused with `invalid_input` on `sort`. The key is passed to SQL as a parameter, never spliced in.
- **A cursor for a field sort holds the field and the last date**, so a cursor from another field or another order is refused (`invalid_cursor`).
- **The types API gives the three values**, so the UI and agents read them at run time. The UI drops a saved sort the type no longer offers and uses the type's default.
- **Indexes for fields the needs-attention view will read are partial expression indexes per type**, hand-written in a migration. Migration 0012 adds the vendor renewal date and the vendor's earliest certification expiry, the second through an immutable SQL function.

## Consequences

### Positive

- A new type gets its own list order and columns with no screen or route code.
- Agents can discover a type's sorts from `type_describe`.

### Negative

- The list query passes the field name as a parameter, so Postgres cannot match it to an expression index. The list sort scans the workspace's records of the type. At Lumen's size this costs nothing. The indexes serve queries that name the field in the SQL, such as the needs-attention view (VEL-539).
- Only top-level date fields can be sorted on. A date inside a list of rows, such as a certification's expiry, needs its own index and query.

- A field marked as a Person picker on any type but Person must name a current Person in Company. The registry refuses the hint anywhere but on a top-level text field. A Person's hard delete is refused (`person_field_in_use`) while any record's Person field names them. That check runs outside the transaction of the write that sets the field, the same gap the owner check has: a field set while the Person was current, just before the archive and the delete, could still point at a deleted Person.
- A field cursor holds the sort and the field, not the type, as the built-in cursors hold no type. A cursor from one type's list starts a page of another type that sorts on a field of the same name. The page is still correct for its own order; it only starts at that date.
- Reading a page's last position throws when a stored record holds a non-text value in a sortable date field. The type's schema refuses that on every write, so it means a record written outside the service, which the reads already treat as an error.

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
