---
title: "ADR-0011: Statuses only editors see"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0008-links-table-and-restricted-references.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0011: Statuses only editors see

## Status

Accepted. The owner approved the VEL-533 plan on 2026-11-30 (plan §12, decision 53).

## Context

A handbook page is drafted before it is published. Viewers should read published pages only. Until now every member of a workspace could read every record in it, and the only boundary was the workspace (plan §3). A draft has to stay out of a viewer's sight on every read: the record, lists, link ends, link targets, a Person's owned records, the tree, and counts such as a tag's uses. A check in each service would be easy to miss in the next one.

## Decision

- **A type declares its editor-only statuses** (`editorOnlyStatuses`). The registry checks each is one of the type's statuses, with no repeats, and that at least one status is left for viewers. The types API gives the list. Page declares `draft`.
- **The workspace scope applies the rule.** `withinScope` on the `record` table adds one condition: in each workspace where the caller is a viewer, a record whose type and status are editor-only is left out. It is part of the statement that reads the record, so a status change cannot slip between a check and the read.
- **A scope must be loaded with the statuses to read records.** `loadWorkspaceScope` takes them from the registry. A scope loaded without them makes `withinScope` on `record` throw, so a service that forgets cannot show a draft.
- **To a viewer, such a record does not exist.** A read answers `not_found`. A list leaves it out, even when filtered on its status. A link to or from it is left out of the viewer's link lists, both ways, and so is a derived owner link on a Person. Showing it as a restricted record would tell the viewer that a hidden record exists in their own workspace, its type from the label, and how many there are. The link reads leave these ends out in SQL, so the 500-link limit and the `truncated` flag count only links the viewer is shown. A far end in a workspace the viewer cannot reach keeps the restricted shape (ADR-0008). Counts the viewer reads leave it out. Owner candidates are Persons, which have no editor-only status.
- **A platform admin gets no other view.** Only the role in the record's workspace counts.

## Consequences

### Positive

- One rule, in the scope module, covers every read path, present and future.
- Agents see the same as the UI: the rule is in the service layer's data access.

### Negative

- A count that must include every record, such as the check before a tag delete, has to read past the scope on purpose. It does so only for editors and owners.

### Risks

- A role change between loading the scope and the read gives one answer under the old role, as it does for workspace membership today.

## Alternatives considered

### A check in each service

Every service would need its own filter, and a missed one would leak a draft. Rejected.

### Drafts in their own table or workspace

It would split a page's history across two places and make publishing a move. Rejected.

## References

- Plan §3, §5.3 and §12 (decision 53)
- `src/server/db/workspaceScope.ts`, `src/server/records/recordTypes.ts`
