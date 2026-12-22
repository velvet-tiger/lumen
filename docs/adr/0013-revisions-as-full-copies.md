---
title: "ADR-0013: Revisions as full copies, in their own table"
status: accepted
date: 2026-11-30
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0006-one-generic-records-table.md
  - 0011-statuses-only-editors-see.md
  - 0012-handbook-tree-in-its-own-table.md
  - 0021-removing-one-revisions-content.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0013: Revisions as full copies, in their own table

## Status

Accepted. The owner approved the VEL-527 design on 2026-11-30 (plan §12, decisions 56 to 63). Amended by [ADR-0021](0021-removing-one-revisions-content.md): one revision's content can now be removed, in place.

## Context

Every change to a record must be kept, so any change can be seen and undone (plan §9.1, §5.6 clause 7.5). Each change needs its provenance: who made it, from which surface, a short summary, and the sources it was based on. Agents will write over MCP in L2, and their changes must say what they did and why.

Until now a record kept only its current state and a revision counter for optimistic concurrency (ADR-0006). The audit log (ADR-0004) records that a write happened, with ids only. It cannot rebuild a record's past content, its past tags, or a tag's past name (ADR-0009).

## Decision

- **A `record_revision` table holds one row per revision.** The row is a full copy of the record after the change: title, slug, status, owner, body, fields, classification, review date, whether it is archived, and its tags. Its key is (record, revision), so it stays in step with `record.revision`.
- **Every write that raises a record's revision inserts exactly one row, in the same transaction.** That is create, update, archive, restore, revert and the handbook's move. A write that rolls back keeps no revision.
- **Provenance is stored with each row.** The actor's kind, account and credential (null until API keys, VEL-542), the surface, an optional summary of up to 500 characters, up to 20 sources of up to 2,000 characters each, and, for a revert, the revision it restored. No email address and no account name is copied: the history shows the account's name as it is now.
- **Tags are copied with their names.** A later rename does not change history.
- **The owner is copied as an id, with no foreign key.** A Person named only in an old revision can still be deleted. The history shows a current Person's name, which every member may see (decision 22).
- **The database keeps rows as written.** A trigger refuses every UPDATE and TRUNCATE, and every DELETE except the cascade from the record's own hard delete. A hard delete removes the record's revisions; its audit entry stays.
- **Viewers do not see draft-era revisions.** In a workspace where the caller is a viewer, a revision made while the record was in one of its type's editor-only statuses is left out, in the statement that reads it (ADR-0011). The list says how many are hidden.
- **A revert is a new revision, always.** Only reverting to the record's current revision number is refused (`no_change`). Reverting to an earlier revision whose content equals the current content still makes a new revision, with its own provenance. It copies an earlier revision's title, slug, status, owner, body, fields, classification, review date and tags. It leaves the archive state, links and a Page's place in the tree alone. It runs through the same checks as an update, names the current revision in `If-Match`, and records `record.reverted`. Editors and owners only, and not on an archived record.
- **A write from MCP must carry a summary and at least one source** (`provenance_required`). The UI and the REST API may leave them out.
- **Records that existed before this table each got one revision**, at their current number, with the actor `system`, the surface `migration`, and a summary saying earlier history is not available.

## Consequences

### Positive

- Any revision can be shown or compared without replaying a chain of changes.
- A revert reuses the update checks, so it cannot write anything an update could not.
- History survives tag renames and Person changes.

### Negative

- Each revision stores the whole body, up to 1,000,000 characters. A record edited often grows the table fast. Storing diffs would be smaller but slower to read and harder to trust.
- Links are not part of a revision. A link added or removed has its own audit entry, and changes no revision (ADR-0008).

### Risks

- An old revision may no longer fit its type after a type changes. A revert then answers `invalid_input`, naming what no longer fits; the history still shows the old copy as stored.
- The database owner can drop the trigger. Stopping that is a hosting decision (VEL-511), as for the audit log.
- The trigger also blocks data migrations on old revisions, such as renaming a status or a field key. A migration that must rewrite history has to drop the trigger and create it again, in the same migration.
- Draft hiding reads the type's editor-only statuses as they are now, not as they were. If a status stops being editor-only, viewers can read the old revisions made in it.
- The trigger function runs with a fixed search path and names `public.record` in full (migration 0016). Without that, a session with a temporary table called `record` could delete revisions.

## Alternatives considered

### Diffs between revisions

Smaller, but each read must replay changes, and one bad diff corrupts every later revision. Rejected.

### History in the audit log

The audit log holds ids only by design, and must outlive a hard delete. Putting content in it would keep a deleted record's content for 7 years. Rejected.

## References

- Plan §5.6, §9.1 and §12 (decisions 56 to 63)
- `src/server/db/schema/revisions.ts`, `src/server/db/revisionWrites.ts`, `src/server/db/revisionReads.ts`, `src/server/services/revisionHistory.ts`, `src/server/records/provenance.ts`
- Migrations `0015_record_revision.sql` and `0016_record_revision_hardening.sql`; `0017_workspace_owner_hardening.sql` applies the same fix to the older owner trigger
