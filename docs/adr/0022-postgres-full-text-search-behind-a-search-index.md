---
title: "ADR-0022: Postgres full-text search behind a search index interface"
status: accepted
date: 2026-12-05
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0011-statuses-only-editors-see.md
  - 0016-stateless-mcp-endpoint-with-bearer-tokens.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0022: Postgres full-text search behind a search index interface

## Status

Accepted.

## Context

People and agents need to find a record by what it says, not only by its title or type (plan §6). Records live in one generic table (ADR-0006), with typed fields in JSONB. Search must cross workspaces, since a person rarely knows where a thing was written down. It must never show a record, a title or a snippet from a workspace the caller cannot reach, or a status the caller may not see (ADR-0011).

The plan names Postgres full-text search for v1 and semantic search for later. The later search will need another store or index, so the code that runs queries should not be spread through the service.

## Decision

1. **One generated column.** `record.search_vector` is a stored tsvector generated from the title (weight A), every string value in `fields` (weight B, through `jsonb_to_tsvector` with `["string"]`) and the body (weight C), with the `english` configuration. A GIN index covers it. No trigger and no type-specific list of fields: a new string field is searchable as soon as a record holds it.
2. **The body is indexed up to 50,000 characters.** A tsvector cannot exceed 1 MiB. A full 1,000,000-character body of distinct words overflows it, and the write fails. Only `left(body, 50000)` is indexed, so every record can be saved. A migration test writes the worst case: string fields at their 256 KiB limit, plus a full body of distinct words.
3. **A `SearchIndex` interface.** `src/server/search/searchIndex.ts` declares `search` and `suggest`. `postgresSearchIndex` is the only implementation. The search service owns input rules, refusals, the cursor and the answer's shape. The index owns the SQL. Semantic search can add an implementation without touching the routes, the MCP tool or the UI.
4. **Only types the registry holds.** Every query matches only the registry's type names, or the one type asked for. A record of a type the registry no longer holds has no view, so opening it would fail.
5. **The scope decides every row.** Every query, including the second query that builds snippets, goes through `withinScope`. A viewer never matches a record in an editor-only status. No new exception was added to the scope module.
6. **Search spans every workspace the caller reaches**, unless the caller names one. A named workspace the caller cannot reach answers `not_found`, the same as one that does not exist. Statuses a list hides, such as an ended vendor, are included. Archived records are left out unless asked for.
7. **Queries.** Search parses the text with `websearch_to_tsquery`, so quoted phrases, `or` and a leading `-` work, and no character is an error. Text that leaves no words, such as only stopwords, matches nothing. So does any query whose terms can all be satisfied by absence (Postgres's `querytree` is `T`): negated words alone, such as `-draft`, or a word joined with `or -word`, such as `acme or -vendor`. Such a query would otherwise match and rank every record in reach. Suggestions match titles only. Every word but the last must match in full, and the last matches as a prefix, stemmed or not. Words are read as letters, combining marks and digits only, so no character reaches `to_tsquery` as an operator, and a word in Devanagari or Thai stays whole.
8. **Order and paging.** Results rank by `ts_rank_cd`, then by last update, newest first, then by id. The cursor is opaque: an offset and a fingerprint of the query and filters. A cursor from another search is refused as `invalid_cursor`. The index reads one row past the page to know whether more follow, and builds snippets for the page's rows only.
9. **Snippets are segments, never HTML.** `ts_headline` marks matches with control characters, which the server turns into `{ text, match }` segments. The UI draws `<mark>` itself. The MCP tool joins them into one string with `**` around each match.
10. **Reads leave the vector out.** `recordColumns` lists every column of `record` except `search_vector`. Every read and `returning` that becomes a record view selects it, so the vector never reaches an API answer.

## Consequences

### Positive

- One index serves REST, MCP and the UI through one service, as the plan requires.
- New types and fields are searchable without a migration.
- Leak tests cover the service, REST with a session and an API key, and MCP with an API key and an OAuth token.

### Negative

- Text past the first 50,000 characters of a body is not searchable.
- Stemming is English only. Words in other languages match only as written.
- An offset cursor can skip or repeat a result when records change between pages. The results page drops a repeat; an agent may see one.
- Every write recomputes the vector, which costs more on records with long bodies.

### Risks

- `recordColumns` is built from the table, so a new column is included on its own. A read that selects the whole table instead would return the vector, so a reviewer must check that new record reads use `recordColumns`.
- `jsonb_to_tsvector` indexes every string field, including ones a future type may want kept out of search. Such a type needs a change to the generated expression.

## Alternatives considered

### A trigger-maintained column, or a column per type

More control over which fields count, at the cost of a trigger or a list to keep in step with the registry. The generated column needs neither.

### An external search engine

More features, but another vendor that holds Lumen data, before the hosting decision (VEL-511). Postgres is enough for v1, and the interface leaves room to change.

### Keyset paging on the rank

A rank is a float that changes with the query, so a keyset cursor would need the rank, the time and the id, and still shifts as records change. An offset with a fingerprint is simpler, and search pages are short.

## References

- Plan §6, §7.3, and decisions 103 to 110 in §12
- VEL-538
- PostgreSQL documentation, "Full Text Search" (chapter 12), for the tsvector size limit, `websearch_to_tsquery`, `ts_rank_cd` and `ts_headline`
