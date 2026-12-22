---
title: "ADR-0021: Removing one revision's content, in place"
status: accepted
date: 2026-12-05
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0005-platform-admin-writes-outside-the-plugin-permission-model.md
  - 0013-revisions-as-full-copies.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0021: Removing one revision's content, in place

## Status

Accepted. The owner approved the VEL-578 design on 2026-12-05 (plan §12, decision 102). This amends ADR-0013: a revision is kept as written, except for this one change.

## Context

A revision holds a full copy of the record (ADR-0013). Secrets and patient information saved into a record stay in every revision that holds them. A revert can bring them back into the record. Lumen never holds patient data or secrets (`AGENTS.md`), so that content must leave the database. Hiding it is not enough.

Two rules constrain the fix. The audit log holds ids only (ADR-0004). The revisions table refuses changes (migration 0015), so the fix needs one narrow, deliberate exception.

## Decision

A platform admin removes the content of one revision, with `POST /v1/admin/workspaces/:slug/records/:id/revisions/:n/redact` and a reason.

- The removal clears the title (to `Removed`), the short name (to `removed`), the body, the fields, the summary and the sources. It sets `redacted_at` and `redacted_by_account_id`.
- The revision keeps its number, time, actor, surface, status, owner, tags, classification and review date. The history still reads in order.
- The record's current revision cannot be removed, so the record never keeps the content. A revision that is already removed cannot be removed again. A revert to a removed revision is refused, so a revert cannot copy the placeholders back into the record.
- The reason is one of `secret`, `patient_information` or `other`. The audit entry `record.revision_redacted` holds the record, the revision and the reason. It never holds the content. It is written in the same transaction as the removal (ADR-0004).
- Members see the revision as removed, with the date and no name. The admin sees no content. The answer names the revision and the time only.
- The database refuses every change to a revision except this one. The removal sets a session key, `<record id>:<revision>`. The trigger accepts the change only when the key matches, the row is not yet removed, and the removal changes only the columns it should.

## Consequences

### Positive

- The content leaves the database for every reader, the history included.
- The audit log says who removed which revision, and why. It holds no content.
- The removal and its audit entry commit together, or neither does.

### Negative

- The trigger stops accidental and code-path changes. It does not stop a deliberate one. Anyone who can write to the table can set the key. Until the database role split (VEL-511), the application role can do this.
- The removal is permanent. Backups taken before the removal keep the content until they expire (VEL-511).
- An editor must save a change before an admin can remove the content of the previous revision. The current revision is never removable.

### Risks

- Response bodies in the idempotency table may keep the content of a create. This was not checked. It is an open item.

## Alternatives considered

### Delete the revision row

Breaks the revision numbers that the history, the links and the compare view rely on. Rejected.

### Hide the content from readers

Leaves the secret in the database and in backups. Lumen never holds that content, so hiding it is not enough. Rejected.

### Rely on SECURITY DEFINER

A SECURITY DEFINER function does not bypass a trigger, because triggers fire for every write. The guard therefore stays in the trigger, and the key scopes the change. Rejected as the only guard. The database role split (VEL-511) is the stronger control.

## References

- Plan §12, decision 102; VEL-578
- Migration `0029_record_revision_redaction.sql`; `src/server/db/revisionRedactions.ts`; `src/server/services/revisionRedaction.ts`; `src/server/records/revisionRedaction.ts`
- ADR-0004, ADR-0005, ADR-0013
