---
title: "ADR-0008: A links table with foreign keys, and restricted references across workspaces"
status: accepted
date: 2026-11-29
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - ../../apps/literad/docs/adr/0007-people-directory-in-company.md
  - 0031-person-is-an-ordinary-workspace-scoped-type.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0008: A links table with foreign keys, and restricted references across workspaces

## Status

Accepted. The owner approved the VEL-528 plan on 2026-11-29.

## Context

Plan §5.4 asks for named links between records, shown on both ends, across workspaces. A workspace is the data boundary (plan §3): a caller reads only the workspaces they are a member of. A link to a record in another workspace must not leak that record. Owners are already stored in `record.owner_id` (ADR-0006), and the plan says owner fields are links too.

## Decision

- **One `record_link` table** (migration 0010): id, the source record's workspace, source id, target id, kind, an optional note of up to 500 characters, when and by whom. Foreign keys hold both ends, never ids inside JSON. The source key is the pair (source id, workspace id) against the record's (id, workspace id), so a link's workspace is always its source's. One link per (source, target, kind). No self-links.
- **Kinds are declared per type pair** in the type registry. The source type declares each kind for a target type, with a label for each end, such as Person "Works on" Project and Project "People on it". A kind is declared once per target type. `owned_by` is reserved.
- **Creating a link needs edit rights on the source's workspace and view rights on the target's.** A target the caller cannot reach answers `not_found`, the same as one that does not exist. Both checks run again inside the transaction, with the memberships and both records locked for share, so losing access or an archive racing the create stops it.
- **A far end the caller cannot reach is a restricted reference.** It carries its workspace (id, slug and name) and nothing else: no id, type, title, status, archive state or fields. A link's note and id belong to its source, so an incoming link from a restricted source shows neither. The id is only for acting on the link, which needs edit rights on the source. The scope module names this as an exception (`linksTouching`, `ownerOf` and `ownedBy` in `db/workspaceScope.ts`): a caller who can see a record may learn which workspace each far end is in. Far-end content is read with `withinScope` only.
- **A restricted Person is named** (decision 31). *Withdrawn on 2026-12-15 by [ADR-0031](0031-person-is-an-ordinary-workspace-scoped-type.md) (VEL-711): a Person now follows normal scope, so a restricted Person end is a plain restricted reference with no `personName`. The rest of this point is kept as the record of the earlier rule.* Persons live in Company, and decision 22 already lets every member of any workspace see current Persons' names. So a restricted far end that is a current Person also carries `personName`, read with `withinDirectoryNames`, and the UI shows it as "{name} ({workspace})", with no link to the Person's page. An archived Person stays a plain restricted reference, as owner candidates leave archived Persons out. Nothing else about the Person is sent.
- **Owners stay in `record.owner_id`** and show as derived `owned_by` links: on a record, its owner; on a Person, what they own. A derived link has no id and is changed by changing the owner, never through the links API.
- **Archiving keeps links.** A visible far end that is archived is marked `archived`. An archived record can gain no link and lose none until it is restored. Create and remove check both ends inside the transaction, with both locked for share. The one exception: removing a link whose target is in a workspace the caller cannot reach goes ahead even if the target is archived, because refusing would tell the caller it is archived.
- **A hard delete removes every link touching the record**, by cascade, and its `record.deleted` audit entry counts them. It locks the record for update before counting, so no link write can land between the count and the delete.
- **A kind may allow one link only** (VEL-608, decision 172). A link definition with `single: true` lets a record make at most one link of that kind to that target type, such as a Contract's "For" link to its Vendor. A second one is refused `link_limit_reached` (409). The create locks the source record `FOR NO KEY UPDATE` first, so two creates at once cannot both pass. The count includes far ends the caller cannot reach, so the limit always holds; the refusal shows only that a link exists, which the Links panel already shows as a restricted reference. The registry refuses `single` on a link whose target type has editor-only statuses, so the refusal cannot reveal a hidden draft (ADR-0011).
- **Links do not change a record's revision.** Revision history (VEL-527) will decide whether links appear in it.
- **Every link write commits with its audit entry**: `link.created` and `link.deleted`, with the kind and both ends' ids. Never a title or the note.

## Consequences

### Positive

- The database keeps both ends of every link real. A link cannot point at nothing, or sit in the wrong workspace.
- "Everything Alex owns" is one read, with no data migration of owners.
- A restricted reference is built field by field, so a later change to the far end's shape cannot leak through it. Tests check the serialised answer from the service and the API.

### Negative

- A restricted reference still shows that a record exists in workspace X, and the link's kind and label hint at its type. The plan accepts this (§5.4).
- A link's audit entry names the target's id even when the target's workspace is one the source workspace's owners cannot read. It is an id, not content.
- *Withdrawn by ADR-0031.* A caller outside Company sees a current Person's name at the end of a link, which tells them that end is a Person. Decision 22 already shows these names to every member.
- *Withdrawn by ADR-0031.* An archived Person shows as a plain restricted reference, while a current one shows by name. The link's kind and label already say the end is a Person, so a caller outside Company can tell that Person is archived. Owner candidates already leave archived Persons out, so this was mostly inferable before.
- A Person's manager stays in the typed fields (decision 24) until a follow-up moves it to a link.
- Link changes are audited only in the source record's workspace. An owner of the target's workspace does not see `link.created` or `link.deleted` for links to their records in their own audit view. A hard delete removes its incoming links by cascade with no `link.deleted` entry: only the count in `record.deleted`, in the deleted record's workspace.
- A link to an archived record in a workspace the caller cannot reach can be removed, so "an archived record loses no link" holds only for those who can see it.
- A removal decides whether the target is visible from the scope it read before its transaction. A caller removed from the target's workspace in that gap can still learn one bit: whether the target is archived.

### Risks

- A type change that drops a declared link kind makes reads of existing links of that kind fail loudly (`StoredLinkMismatchError`), as ADR-0006 does for records. Such a change needs a data migration.

## Alternatives considered

### Link ids inside each record's JSON fields

No foreign keys, so a deleted record would leave links pointing at nothing, and "links to this record" would need a scan of every record.

### Moving owners into the links table

Needs a data migration and a second place to check that every record that needs an owner has one. Deriving the link from `owner_id` gives the same reads now. It can still move later.

### Hiding a link to a record the caller cannot see

The plan asks for the link to show as "restricted record in workspace X", so a reader knows something is there and whom to ask.

## References

- Plan §3, §5.4, §12
- [ADR-0006](0006-one-generic-records-table.md), [ADR-0007](../../apps/literad/docs/adr/0007-people-directory-in-company.md)
- `src/server/db/schema/links.ts`, `src/server/services/links.ts`, `src/server/db/workspaceScope.ts`
