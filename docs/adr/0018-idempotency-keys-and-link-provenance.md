---
title: "ADR-0018: Idempotency keys on create, and link provenance in its own table"
status: accepted
date: 2026-12-01
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0008-links-table-and-restricted-references.md
  - 0013-revisions-as-full-copies.md
  - 0016-stateless-mcp-endpoint-with-bearer-tokens.md
  - 0017-in-memory-rate-limits-per-credential.md
---

# ADR-0018: Idempotency keys on create, and link provenance in its own table

## Status

Accepted on 2026-12-01 (VEL-545). The 24-hour window is an owner decision.

## Context

VEL-545 lets agents write over MCP: `record_create`, `record_update`, `record_archive`, `link_create` and `link_delete`. Plan §9.1 asks that every agent write explains itself, and that a retry never makes a second copy.

An MCP exchange can end before its tool does: the client hangs up, or the exchange runs past its 30-second deadline (ADR-0016). The client then never sees the answer. A create that committed anyway, then retried, would make a duplicate. Update and archive already name the revision they are based on, so a retry of either is refused as stale. A create has no such guard.

Records keep provenance in their revisions (ADR-0013): actor, surface, summary and sources. Links are not part of a revision. Before VEL-545 a link change left only an audit entry, which holds ids and the kind, and no summary or sources.

## Decision

**Idempotency keys on create.** `RecordService.createIdempotent` takes a key chosen by the caller. The MCP `record_create` tool requires one.

- A key belongs to the credential that sent it. The table `idempotency_key` has the primary key (credential id, key), so two credentials never share a key. Only an API key has a credential id today. A session's create with a key is refused until REST takes keys (VEL-531).
- A key is 1 to 200 characters, with no invisible ones, and is matched exactly.
- The row holds the operation (`record.create`), a SHA-256 hash of the arguments as canonical JSON (the operation, the workspace id and the parsed input, without the key), the record id and workspace id it made, and when.
- The row is written in the create's transaction, after every check that answers a refusal and before the record's insert. A create and its key commit or roll back together.
- The same key with the same hash within 24 hours answers with the record it made, read now through the caller's scope. It writes nothing: no record, revision or audit entry. A record the caller can no longer reach answers `not_found`.
- The same key with another hash or operation is refused as `idempotency_key_reused`.
- Two creates with one key at once: the second waits on the first's uncommitted key row, finds it taken, rolls back, and answers from the key as above.
- A key older than 24 hours is free. A create overwrites its row in the same insert. The `idempotency.purge` job deletes old rows every hour.

**An abort signal before commit.** Record create, update and archive, and link create and remove, take an optional `AbortSignal`. Each checks it inside its transaction, after its last statement. An aborted signal rolls the transaction back, and the write answers `cancelled`. The MCP write tools pass the exchange's signal.

**Link provenance in `record_link_change`.** Each link created or removed writes one row in the same transaction: the link id, the source record and its workspace, the target id, the kind, `created` or `deleted`, the actor kind, account and credential, the surface, the summary and the sources. Summary and sources follow the revision rules. A link write from MCP must carry both, or it is refused as `provenance_required`, as for records (decision 63). The REST link routes accept both, optionally.

A hard delete removes every link touching the record through the `record_link` cascade. Inside the hard delete's transaction, before the delete, each link from another record to it gets a `deleted` row, with the platform admin as actor, so the surviving source keeps a whole history. These rows carry no summary and no sources: the admin's text is about the deleted record, and the source may be in a workspace that could not see it (ADR-0008, decision 31). The row says who removed the link, and when. The row is keyed to the source record in its workspace, so a hard delete of the source takes its own rows. The link id and target id have no key: a removed link is gone, and a target may be deleted while the history stays. A trigger keeps rows as written, as for revisions: no UPDATE or TRUNCATE, and no DELETE except the cascade.

## Consequences

### Positive

- An agent can retry a create after a lost answer without making a duplicate.
- A write abandoned before commit leaves nothing behind.
- Every link change, from any surface, says who, where from, and, from MCP, why and from what.

### Negative

- A create with a key reads the key once before the transaction and writes it once inside.
- A key's hash covers the summary and sources too. A retry that rewords the summary is refused as reused, not replayed.
- Link changes are not part of `record_history`, which shows record revisions only. Since VEL-581 the History panel's "Link changes" section, `GET .../records/:id/link-changes` and the MCP tool `record_link_history` show them. A change whose far end no longer exists is shown only to a caller who is editor or owner in every workspace they reach, a viewer-level key counting as a viewer: a deleted record keeps no status or workspace, so Lumen cannot tell whether they could have seen it, such as a hard-deleted draft page in a workspace where they are a viewer (decision 91). The page cursor breaks ties on `md5(id)`, so it never names a change's id.
- An API key's name is now visible to every reader of a record's history, viewers included. That is wider than before: ADR-0015 showed key names only to the key's person and workspace owners. The API keys screen says so.

### Risks

- A signal that aborts after the check cannot stop the commit. The idempotency key covers a retried create; a retried update or archive is refused as stale.
- A key row has no key to its record. A replay after a hard delete answers `not_found`, which is correct, but the row stays until the purge.

## Alternatives considered

### Keys in process memory

Lost on restart, and a second instance would not see the first's keys. A create's key must commit with the create.

### Keys keyed by account, not credential

Two of a person's agents could choose the same key and see each other's records as replays. Keying by credential keeps each agent's keys its own.

### Link provenance in the audit log

The audit log holds ids only (ADR-0004), so a summary or a source, which can name a person, does not belong there.

### Links as part of a record's revision

ADR-0013 keeps links out of revisions: a link touches two records, and either may be out of the reader's reach.

## References

- Plan §7.3 and §9.1, decisions 63 and 88 to 90
- VEL-545, VEL-531 (REST idempotency keys), VEL-548 (content guardrails), VEL-569 (proposals)
- `src/server/services/idempotency.ts`, `src/server/services/writeCancellation.ts`, `src/server/db/schema/idempotencyKeys.ts`, `src/server/db/schema/linkChanges.ts`, migration 0020
