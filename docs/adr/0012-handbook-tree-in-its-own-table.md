---
title: "ADR-0012: Handbook tree in its own table"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0009-tags-per-workspace-with-a-join-table.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0012: Handbook tree in its own table

## Status

Accepted. The owner approved the VEL-533 plan on 2026-11-30 (plan §12, decisions 50 and 55).

## Context

Handbook pages nest into a tree (plan §5.3). People reorder and re-parent pages by dragging. A parent must stay a real page in the same workspace, a page must never sit under itself, and two moves at once must not leave a loop. Typed fields live in `record.fields` as JSON (ADR-0006), where the database cannot keep a parent real.

## Decision

- **A `page_tree` table holds where each page sits**: `record_id` (the key), `workspace_id`, `parent_id` (null at the top) and `sort_key`. Both foreign keys name the pair (id, workspace_id) on `record`, as `record_tag` does, so a parent is always in the page's workspace. A hard delete of a page takes its row; a page that is still a parent cannot be deleted. The table is in the scope registry.
- **Every page has exactly one row**, written in the same transaction as its create: last under the parent named, or last at the top. The service checks that the page and its parent are pages. An update cannot change a page's place.
- **Siblings are ordered by fractional sort keys**: base-36 fractions written with their digits, compared byte by byte. There is always a key between two others, so a move writes the moved row only. A key is at most 64 characters (migration 0014). When a new key would be longer, every sibling under that parent gets a fresh, evenly spaced key in one statement, under the tree lock, with no new revisions: no page changes place. Siblings never share a key: a unique constraint on (workspace, parent, key), with the top of the tree as one group (`NULLS NOT DISTINCT`), checked at the end of each statement so the renumbering statement can pass through old and new keys.
- **The children of an archived page can still be reordered among themselves.** Moving any other page under an archived page is refused.
- **A move is its own route and service call**, `POST .../handbook/:id/move` with `{ parentId, beforeId? }` and `If-Match`. It takes a per-workspace advisory lock, locks the new parent for share, walks its ancestry with a recursive CTE to refuse a loop, bumps the page's revision and records `page.moved` with the old and new parent ids in the same transaction. Creates take the same lock.
- **The tree read gives the pages a caller may see in tree order.** A page whose parent is not shown sits at the top: a hidden draft gives no sign; an archived parent marks the page `detached`.

## Consequences

### Positive

- The database keeps every parent real and in the right workspace, whatever the code does.
- A move touches one tree row and one record row, so concurrent moves elsewhere rarely wait long.
- The per-workspace lock makes the loop check safe without a serialisable transaction.

### Negative

- Moves in one workspace run one at a time. At Lumen's size this costs nothing.
- Sort keys grow when pages are placed between the same two keys many times, until the 64-character cap makes the parent's pages take fresh keys.

### Risks

- A page row written by hand outside the service could name a parent of another type. The service checks the type; the database does not.

## Alternatives considered

### The parent in `record.fields`

No foreign key could hold it, and a move would rewrite the page's fields and need its own checks. Rejected.

### A position number per sibling

Every move would renumber the siblings after it. Rejected for the sort keys.

### A closure table or materialised paths

Faster ancestry reads, but every move rewrites a subtree. The handbook is small, so a recursive CTE is enough.

## References

- Plan §5.3 and §12 (decisions 50 and 55)
- `src/server/db/schema/pageTree.ts`, `src/server/services/handbook.ts`, `src/server/records/sortKeys.ts`
