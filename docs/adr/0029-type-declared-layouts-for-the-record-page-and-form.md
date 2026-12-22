---
title: "ADR-0029: Record types declare the layout of their page and form"
status: accepted
date: 2026-12-08
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0010-type-declared-list-sorts-and-columns.md
  - 0020-lumen-as-a-starter-with-an-instance-folder.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0029: Record types declare the layout of their page and form

## Status

Accepted. The owner approved the VEL-649 work on 2026-12-08, with decision 174 in plan §12.

## Context

The generic record screens (VEL-532) drew every type in one fixed order. The record page showed the envelope values, then each field, then the body, then the panels for links, external references, attachments and history. The create and edit form followed much the same order. A Project and a Person read very differently, but the screens could not show that. A long body pushed the links and history far down the page.

Changing the order for one type would have meant type-specific screen code, which the generic screens set out to avoid (ADR-0006).

## Decision

- **A type may declare a layout** (`layout` on `RecordTypeDefinition`, in `src/server/records/recordLayout.ts`). A layout is plain data: a list of sections. Each section has an optional heading and one to three columns. Each column is an ordered list of item ids. A section may give `widths`, one share per column from 1 to 4: `[2, 1]` makes the first column twice as wide as the second. Left out, the columns are equal. A column may be empty beside a full one, because blank space can be deliberate. A section must place at least one item.
- **Item ids name the envelope, the body, the panels and the fields.** The envelope items are `status`, `owner`, `tags`, `reviewBy`, `classification` and `updated`. The body is `body`. The record page's panels are `links`, `externalRefs`, `attachments`, `history` and `ownedRecords`. Each top-level typed field is `field:<key>`. Since VEL-764 a layout may also place a panel of the instance's own, as `panel:<key>` ([ADR-0034](0034-instance-screens-and-record-panels.md)). It never has to.
- **Each type must place exactly the items it has.** Every type places `status`, `owner`, `tags`, `reviewBy`, `updated`, `body`, `links`, `attachments` and `history`. A type with a classification places `classification`. A type that declares an external reference places `externalRefs`. The Person type places `ownedRecords`. Each top-level field is placed as `field:<key>`.
- **The registry refuses a bad layout at start-up.** It throws for no sections, a section with fewer than one or more than three columns, a section that places nothing, a heading that is blank, has a space at either end or is longer than 100 characters, widths that do not match the column count or hold a share outside 1 to 4, an item the type does not have, an item placed twice, and an item left out.
- **A type that declares no layout gets the default.** It is one section with no heading and one column, in the order the record page had before: `status`, `owner`, `tags`, `reviewBy`, `classification` (if any), each field in schema order, `updated`, `body`, `ownedRecords` (if any), `links`, `externalRefs` (if any), `attachments` and `history`. The form follows the same order, so a type with no layout has a form that differs from the old one: the parent picker for a new Page now sits above Status, and the tag picker sits between the short inputs.
- **The types REST route always serves a layout**, the declared one or the default, on the list and on one type. The web never handles a missing layout. The MCP `type_describe` tool leaves the layout out, because agents do not need presentation.
- **The record page and the form share one layout.** One renderer, `src/web/records/RecordLayoutView.tsx`, draws both. The page draws every item. Runs of envelope values and fields in a column share one list. A panel under a section heading draws its own heading one level lower (`src/web/records/panelHeadings.tsx`). The form draws the envelope inputs, the tag picker, each field input and the body editor. It draws nothing for `updated` and the panels. The form keeps the title first, then the parent picker for a new Page, then the layout. "About this change", the kept-work panel and the Save and Cancel buttons come after the layout by default. A layout may set `formActions: 'column'` to draw them at the foot of its last section's last column instead (VEL-715). The registry refuses any value but `below` or `column`. The record page ignores it.
- **Columns stack below the `md` breakpoint**, in column order, so the reading order follows the layout. Above it, a section with widths sets `grid-template-columns` to `minmax(0, <n>fr)` per column.
- **Layouts are instance choices.** This instance declares its layouts in `src/instance/server/layouts.ts` and attaches each to its type in `src/instance/server/recordTypes.ts` (ADR-0020). Core types declare none.
- **The layouts were designed with a temporary editor.** A development-only drag and drop editor let the owner arrange each type on the real screens and export the result as JSON. It was removed before the work merged, and no build ever held it.

## Consequences

### Positive

- Each type's page and form can be arranged with no type-specific screen code.
- Changing a layout is a change to one data file, checked at start-up.
- A type with no layout keeps the record page it had before. Its form follows the same order, with the title and the Pages parent picker fixed above it.

### Negative

- Adding a field to a type that declares a layout fails start-up until the layout places the field. The error names the missing item.
- The page and the form cannot be arranged apart. A form that needs another order needs another decision.

### Risks

- A layout written for a wide screen can read poorly on a narrow one, where its columns stack. The column order decides the stacked order, so a layout should put the most important column first.

## Alternatives considered

### Layouts kept in the database and edited in the UI

More flexible, and an owner could change a layout without a release. It needs a table, revisions, permissions and an editor that stays. Layouts change rarely, so data in code is enough.

### One layout for the page and another for the form

Each screen could be tuned. It doubles the work for every type and lets the two screens drift apart.

### Free column widths, such as percentages

More choice. Shares from 1 to 4 cover the arrangements the owner wanted, and a small set keeps layouts easy to read and check.

## References

- Plan §12, decision 174
- `src/server/records/recordLayout.ts`, `src/server/records/recordTypes.ts`
- `src/instance/server/layouts.ts`, `src/instance/server/recordTypes.ts`
- `src/web/records/RecordLayoutView.tsx`, `src/web/records/panelHeadings.tsx`, `src/web/records/RecordDetailPage.tsx`, `src/web/records/RecordEditPage.tsx`
