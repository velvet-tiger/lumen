---
title: "ADR-0009: Tags in a per-workspace table, joined to records with composite keys"
status: accepted
date: 2026-11-29
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - ../../apps/literad/docs/adr/0007-people-directory-in-company.md
  - 0008-links-table-and-restricted-references.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0009: Tags in a per-workspace table, joined to records with composite keys

## Status

Accepted. The owner approved the VEL-529 plan on 2026-11-29, with the decisions in plan §12 (decisions 32 to 41).

## Context

Plan §5.2 asks for a list of business areas, such as HR, IT and Software engineering, used to group records of every type. The issue called them capabilities. The owner renamed them **tags** (decision 32). Each workspace is a data boundary (plan §3), so each needs its own list. A record can have several tags. A Person had a free-text `capabilities` field until now (decision 25), which the tags replace (decision 39).

## Decision

- **A `tag` table** (migration 0011): id, workspace, name, archive time and timestamps. Flat: there is no parent column. One can be added later by migration. A name is trimmed, 1 to 80 characters, and unique in its workspace ignoring case, by a unique index on `(workspace_id, lower(name))`.
- **A `record_tag` join table**: record id, tag id and workspace id, with the primary key (record id, tag id). Both foreign keys are composite: `(record_id, workspace_id)` against the record's `(id, workspace_id)`, and `(tag_id, workspace_id)` against the tag's `(id, workspace_id)`. So the database itself refuses a tag from another workspace. Deleting a record cascades to its rows. Deleting a tag a record still carries is refused.
- **Both tables are workspace-owned** and in the scope registry (`db/workspaceScope.ts`). Every read and write takes its workspace condition from `withinScope`.
- **Tags are part of the record envelope** (decision 38). They change through record create and update (`tagIds`), so a change of tags makes a revision, needs the expected revision (`If-Match`), and records `record.updated`. At most 20 per record, each once (decision 41). A tag being added must be a current tag of the record's workspace; one the record already has may stay when it is archived (`tag_invalid` otherwise). The write locks each tag for share in its transaction, so an archive or delete of a tag waits for it, and one that committed first stops it.
- **A tag in use is archived, not deleted** (decision 35). Archiving hides it from pickers and leaves it on its records. Delete works only on a tag no record carries, archived records included. The delete locks the tag for update before it counts, and the restrict key is the backstop.
- **Any member reads a workspace's tags; editors and owners manage them** (decision 33). A rename needs no `If-Match` (decision 37). Each tag write records `tag.created`, `tag.renamed`, `tag.archived`, `tag.restored` or `tag.deleted` in the same transaction, with the tag's id only and no name (decision 40).
- **Names are visible text.** The service normalises a name to NFC, maps every space separator (Zs, such as a no-break space) to a plain space, collapses runs of spaces to one, and trims. It then refuses any control or format character (Cc, Cf), line or paragraph separator (Zl, Zp), default-ignorable code point (such as U+034F, U+3164 or U+FE0F), private-use character (Co), or the Braille blank U+2800. So "HR" and "H\u200BR" cannot both exist, and "Sales and" written with a no-break space or two spaces is the same name, which the unique index refuses. Out of scope: homoglyphs, letters from another script that look the same, such as Cyrillic "Н" for Latin "H". The rule is shared in `records/textRules.ts` (`normaliseName`, `hasInvisibleCharacter`).
- **A workspace has at most 500 tags**, archived ones included. The create counts them inside its transaction, under an advisory lock per workspace, and refuses with `tag_limit_reached`.
- **A record list filters by one tag** (decision 36). An unknown tag id, or one from another workspace, gives an empty page, as an unknown owner does.
- **Tags are not shown at a link's far end**, on owner candidates, or on a Person's owned records. Each of those shows only what it showed before.

## Consequences

### Positive

- The database keeps every record's tags real and in the record's own workspace. No code path can attach a foreign tag.
- "Every record tagged HR" is an index lookup on `record_tag`.
- A tag rename changes one row, and every record shows the new name.

### Negative

- Each record read makes one more query, for the tags of the records on the page.
- The audit log says a record was updated, not which tags changed. Revision history (VEL-527) can add that.
- A rename has no conflict check: two people renaming one tag at once leave the last name.
- The audit log cannot rebuild a tag's past names or a record's past tags. Revisions (VEL-527) must store them.
- Record titles do not yet get the visible-text rule that tag names have.
- `make seed` matches starter tags by name. A starter tag someone renamed is created again under its original name on the next seed.

### Risks

- Workspaces may grow lists that mean the same thing under different names. Nothing joins tags across workspaces. That is the point of a per-workspace list, but a cross-workspace view would need a mapping.

## Alternatives considered

### Tag names inside each record's JSON fields

No foreign keys, so a renamed or deleted tag would leave stale names on records, and filtering would scan every record's JSON.

### One list shared by every workspace

Simpler, but a workspace is the data boundary, and an app's workspaces may belong to separate legal entities, as Literad's do (decision 11). Each workspace owns its own list.

### A hierarchy now

The plan allows a parent later. Nothing needs one yet, and a nullable column can be added by migration without changing the join table.

## References

- Plan §4, §5.2, §12
- [ADR-0006](0006-one-generic-records-table.md), [ADR-0008](0008-links-table-and-restricted-references.md)
- `src/server/db/schema/tags.ts`, `src/server/services/tags.ts`, `src/server/services/records.ts`, `src/server/db/seedTags.ts`
