---
title: "ADR-0026: External references as cached snapshots behind providers"
status: accepted
date: 2026-12-06
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0013-revisions-as-full-copies.md
  - 0021-removing-one-revisions-content.md
  - 0024-kelpie-connections-hold-a-sealed-workspace-key.md
  - ../architecture/kelpie-api.md
  - ../plans/plan.md
---

# ADR-0026: External references as cached snapshots behind providers

## Status

Accepted, 2026-12-06. The owner approved the brief for VEL-557 on 2026-12-06. Plan §12 records its decisions as 134 to 138.

## Context

Plan §8 lets a Vendor point at its Company in Kelpie, and a Project at Kelpie deals, opportunities and partnerships. The plan called this pointer a KelpieRef.

Kelpie owns external people and companies. Lumen must not copy them (AGENTS.md). But a list of vendors must show each vendor's Kelpie company without calling Kelpie once per row. And Kelpie may be down, or may delete a record, while Lumen still holds the pointer.

Kelpie is the first outside system Lumen points at. It may not be the last. A pointer built for Kelpie alone would need a second table for the next system.

## Decision

1. **A generic external reference.** One table, `external_ref`, holds every pointer from a record to an item in an outside system. A row names its provider, its object type and the outside id.
2. **Providers in code.** A provider names the object types it can point at, fetches a snapshot of one item, and reads a pasted id or address. Providers live in `src/server/externalRefs/`. Kelpie is the only provider. There is no plain-link provider.
3. **A small snapshot.** A reference keeps a display name, a summary and a link, and the source it came from. For Kelpie the source is the Kelpie workspace id. Nothing else from the outside system is stored. Lists and record pages read the snapshot and never call a provider.
4. **Types declare what they take.** `RecordTypeDefinition.externalRefs` lists provider, object type and label. The registry checks each against the providers at start-up. The types API shows them. The instance declares them: Vendor takes `kelpie:company`; Project takes `kelpie:deal`, `kelpie:opportunity` and `kelpie:partnership`. No type takes a Kelpie person.
5. **Adding and removing change the record.** Each names the record's revision in `If-Match`. One transaction checks the revision, changes the reference, raises the revision, writes a revision row and writes an audit entry. The provider's fetch runs before the transaction, so no transaction waits on the outside system. A stale revision answers 409 `stale_revision` with the record as it is now.
6. **Revisions carry references.** `record_revision.external_refs` holds the record's references after each change, by provider, object type, outside id and display name. Every writer of a revision carries them. A revert restores content and leaves references alone, as it leaves links alone. The append-only trigger holds the column unchanged, so removing a revision's content (ADR-0021) keeps its references, as it keeps its tags.
7. **A refresh is a cache update.** It fetches the item again and stores the new snapshot. It makes no revision. An item the provider says no longer exists is marked gone (`gone_at`) and kept. When the provider cannot answer, nothing changes.
8. **Limits.** A record holds at most 20 references. A record points at one item once.
9. **The Kelpie provider.** It reads `GET /v1/<collection>/:id` with the workspace's sealed key (ADR-0024). The request has a 10-second timeout and follows no redirect. The answer is parsed for id, name and summary only. The id must match the one asked for. An id must use letters, digits, `_` and `-` only. The link is `<connection origin>/<collection>/<id>`, the path Kelpie's own web app uses.
10. **The key stays out of every answer.** No answer, log line, error or snapshot holds the Kelpie key.
11. **Routes now, MCP later.** VEL-557 builds the REST routes: list, add, remove and refresh under `.../records/:id/external-refs`. The MCP tools, `record_get` including references, and `lumen_guide` text belong to VEL-564.

### Assumptions to confirm

These are the developer's readings where the brief was silent. Each is built and tested, and each can change without a migration.

- **A successful refresh clears the gone mark.** An item that comes back in Kelpie stops showing as gone.
- **A refresh needs editor or owner, works on an archived record, and writes no audit entry.** Adding and removing are refused on an archived record, as links are.
- **A provider that cannot answer gives 424.** The UI treats any 5xx as Lumen's own fault, and this is the outside system's. The body names the provider's reason and a message for a person.
- **A connection that now reaches another Kelpie workspace answers "unavailable".** A refresh compares the reference's source with the connection's Kelpie workspace. When they differ it changes nothing, so an item is never marked gone because Lumen asked the wrong workspace. While Lumen does not know which Kelpie workspace the connection reaches, after a key change and before a check succeeds, an add or a refresh answers unavailable (`not_checked`), so no reference is stored without a source.
- **A pasted Kelpie address is read by its path only.** The host is not checked, because the fetch only ever goes to the workspace's own connection.

## Consequences

### Positive

- A second outside system needs a provider and a declaration, not a new table.
- Lists and record pages work while Kelpie is down.
- History shows when a reference was added or removed, and by whom.

### Negative

- A snapshot can be out of date until someone refreshes it. Webhook refresh and the nightly reconcile (plan §8) are later work.
- Every reference change raises the record's revision, so a reference added at the same time as an edit makes one of the two stale.

### Risks

- Kelpie's web paths are read from Kelpie's source, not seen live. A path change there breaks the "Open in Kelpie" link until the snapshot is rebuilt.
- Kelpie id prefixes beyond `com_` are not verified, so ids are checked for safe characters only.

## Alternatives considered

### A Kelpie-only table

Simpler for one system. It needs a second table, a second service and a second panel for the next system.

### References as links to stub records

Would reuse the links table. It would copy outside items into Lumen as records, which the rule on Kelpie forbids.

### References outside the revision

Adding or removing would change nothing a person can see in History. The owner chose to make each change a revision.

## References

- Plan §4, §5.3, §8 and §12 decisions 134 to 138.
- [`../architecture/kelpie-api.md`](../architecture/kelpie-api.md)
- ADR-0024 for the sealed key.
