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
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0026: External references as cached snapshots behind providers

## Status

Accepted, 2026-12-06. The owner approved the brief for VEL-557 on 2026-12-06. Plan §12 records its decisions as 134 to 138. The owner approved the search for VEL-558 on 2026-12-06; plan §12 records it as decisions 139 to 145. The owner approved the stage for VEL-560 on 2026-12-06; plan §12 records it as decisions 153 to 157.

Providers from an instance were added on 2026-12-22 for VEL-763. The owner confirmed that section the same day; plan §12 records it as decision 196.

Amended for contacts by [ADR-0027](0027-contacts-read-live-from-kelpie-and-never-stored.md) (VEL-559). The rule that lists and record pages never call a provider holds for snapshots. Contacts are read on request, held for one minute in memory and never stored.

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

### Search

Added for VEL-558 (decisions 139 to 145).

1. **A provider may search.** `ExternalRefProvider.search` is optional. A declaration says `searchable`, and the provider registry refuses a provider whose `search` does not match it. A picked result is added by sending its id as the address, so the registry also refuses a provider that searches without `parseAddress`. The types API shows `searchable` with each declared kind, so the UI knows whether to offer a picker.
2. **Who may search.** A search needs editor or owner on an active record, and a provider and object type the record's type declares. The query is trimmed and holds 2 to 200 characters. A search gives at most 10 results. Each result says whether the record already points at it. A provider with no search answers `search_not_supported`.
3. **Nothing is stored.** Results are not stored, and no transaction is open while the provider answers. Picking a result adds it through the add flow above, so the snapshot, revision and audit entry are the same as for a paste.
4. **The Kelpie search.** It reads `GET /v1/search?q=&type=&limit=` with one `type` per call, under the same rules as a record read. It parses only `id`, `title`, `subtitle` and `snippet` from the group asked for. The title becomes the name, the subtitle the description, and the snippet the detail, each cleaned and cut like a snapshot. Items are read leniently, so one bad item does not fail the search: a result whose id is empty or unsafe, or whose name is missing or empty, is dropped.
5. **The create link.** Kelpie has no address that creates an item, so the link opens the collection list, `<origin>/<collection>`, where Kelpie's Add button is (Source: Kelpie's web app, not seen live). Lumen never creates Kelpie records.
6. **A budget, with a share for each caller.** Each Lumen workspace may make 120 Kelpie searches a minute, counted in process memory in a fixed window, like the request limits (ADR-0017). Each caller may make at most 40 of them, so one person cannot block the picker for everyone else in the workspace. A caller is the person who searches: their sessions, API keys and OAuth connections all draw on one share, because a person may hold any number of keys. Over either, a search answers unavailable `rate_limited` without calling Kelpie; a search refused by the caller's share spends nothing of the workspace's. Both counts are cleared each window, so memory holds only the current minute. Kelpie's own 429 answers the same. Several server instances would each count separately.
7. **No MCP tool yet.** VEL-564 owns the Kelpie MCP tools. The REST route takes API keys.

### Stage

Added for VEL-560. It amends point 3: the snapshot also keeps a status. It amends point 9: the record read also parses `stage_id`, and a second call reads the stage's label.

1. **A snapshot keeps a status.** `ExternalSnapshot.status` is the item's stage or status, as the outside system names it. It is null when the item has none. It is cleaned like a name and cut to 100 characters. The `external_ref.status` column holds it (migration 0035).
2. **Kelpie's status is the pipeline stage label.** A deal, opportunity or partnership answers a `stage_id`. The provider reads `GET /v1/pipeline_stages/:id` once per fetch and keeps the label. A company has no stage, so its status is null and no stage is read.
3. **A failed stage read fails the fetch.** Any failure, a 404 included, answers unavailable with its reason. An add is refused, and a refresh changes nothing, so a stage Lumen knows is never wiped.
4. **The key needs `pipeline_stages:read`.** Kelpie's `read:objects` does not give it. The connection check reads `GET /v1/pipeline_stages?limit=1`, and a 403 there is `missing_scope` (ADR-0024).
5. **Status is cached data, like the summary.** Revisions do not keep it. Adding or refreshing stores it; a refresh still makes no revision and no audit entry.
6. **Existing references show no stage until refreshed.** Migration 0035 adds the column empty.

### Providers from an instance

Added on 2026-12-22 for VEL-763. It amends point 2: Kelpie is no longer the only provider. The owner decided the first three points, in ADR-0032 and in plan §12 decision 187. The owner confirmed the rest on 2026-12-22 (decision 196). It is built and tested. The names in it become public API when the packages are published.

1. **An instance passes its own providers beside Kelpie's.** The record type registry checks each type's references against the combined list.
2. **Kelpie stays in core, and an instance turns it on.** Lumen runs without it.
3. **A provider that must store a secret needs its own ADR.** So a provider gets no way to store one.
4. **`ServerInstance.externalRefProviders` lists them.** An entry is `KELPIE_PROVIDER` or the result of `defineExternalRefProvider({ declaration, create })`. Left out or empty means no providers. `create` runs once, when the web service starts. The worker and the commands never run it, because the only job that reads an item is Kelpie's.
5. **`create` gets a logger and a clock, and nothing else.** An author passes their own settings in. One token then serves the whole app, and a token for each workspace is not possible yet.
6. **An instance's provider is not trusted.** One wrapper, `guardedProvider.ts`, parses and rebuilds every answer. It cleans and cuts text, takes `http` and `https` addresses only, and drops a search result whose id `parseAddress` does not read back. It looks at 100 results of a search, and keeps 200 contacts with 20 titles each. It refuses a refresh whose snapshot has another source than the stored one (`source_changed`). A throw, a wrong shape or 10 seconds without an answer becomes `unavailable`, with a message of core's own. The log holds the provider, the method, a reason, ids and an error class from a fixed list. It never holds the error's name or message, which are the provider's. Kelpie's provider has its own checks and does not go through it.
7. **An instance's provider cannot answer `not_connected`.** That refusal sends a person to a Settings panel, and only Kelpie has one. A provider says why in an `unavailable` instead.
8. **A reference outlives its provider.** When the instance no longer lists a provider, its references keep their snapshot. They can be removed, and not refreshed or added. Record pages, lists, history, `record_get` and the seed do not need the provider.
9. **Without Kelpie there is no trace of it in use.** There are no Kelpie routes, jobs, schedule, Settings panel or Person block, and no word of it in the MCP tools or the guide. `SECRET_ENCRYPTION_KEY` is not required. The tables, their migrations and the audit entries stay.
10. **`GET /v1/sections` names the listed providers**, as `externalRefProviders`. The web already reads it after sign-in, so it knows what to show without a request that fails.
11. **Each provider has a search budget of its own.** The limits are Kelpie's: 120 searches a minute for a workspace, with a share of 40 for each person. The wrapper counts, so an author cannot leave it out. Over either, the search answers `unavailable` with `rate_limited`, and the provider is not asked.
12. **Turning Kelpie off deletes no key.** A workspace that is still connected keeps its sealed key and webhook secret. The server logs their count when it starts. To delete them, turn Kelpie on again and disconnect each workspace.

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

- Plan §4, §5.3, §8 and §12 decisions 134 to 145.
- [`../architecture/kelpie-api.md`](../architecture/kelpie-api.md)
- ADR-0024 for the sealed key.
