---
title: "ADR-0025: Contracting entities as a managed list"
status: accepted
date: 2026-12-05
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0005-platform-admin-writes-outside-the-plugin-permission-model.md
  - 0013-revisions-as-full-copies.md
  - 0020-lumen-as-a-starter-with-an-instance-folder.md
---

# ADR-0025: Contracting entities as a managed list

## Status

Accepted (VEL-601).

## Context

A Vendor names the legal entity that holds its contract. A policy Page names the entities it binds. Until now the values were fixed in code. VEL-585 moved them into the instance settings (ADR-0020): `literad`, `nextrad` and `both`. The Vendor and Page types turned that list into a `z.enum` when they loaded.

That had two costs:

- Adding a company needed a code change and a deploy.
- `both` was a value of its own. It meant "Literad and Nextrad", so a third company would need `literad_and_acme`, `all` and so on.

## Decision

1. **The list is data.** A `contracting_entity` table holds each entry: a uuid id, a key, a name, and when it was archived. It is organisation-wide, with no workspace id, so it sits outside `workspaceScope`.
2. **A key never changes.** Records store keys, so a key is fixed when an entry is created. It is lower-case letters, digits and single underscores, at most 100 characters. The name can change. A name is unique ignoring case.
3. **Entries are archived, never deleted.** An archived entry leaves the pickers and stays on the records that hold it.
4. **Only a platform admin changes the list**, under `/v1/admin/contracting-entities` and on `/admin`. Anyone else gets 404, as on the rest of `/v1/admin` (ADR-0005). Every change commits with its audit entry, which names the entry by id and key (ADR-0004).
5. **Anyone who can call Lumen reads the list**: `GET /v1/contracting-entities`, for a session or an API key, and the MCP tool `contracting_entities_list`.
6. **A field marker ties a field to the list.** A type sets `x-lumen-contracting-entity` on the text items of a top-level list field, or, since VEL-608, on a top-level text field that holds one key, such as a Contract's `contractingEntity`. The registry refuses it anywhere else. The generic form shows tick boxes for a list and a single choice for one key. On create, update and revert, the record service checks each marked value. A key new to the record must name a current entry. A key the record already holds may name an archived one. Anything else is refused as `invalid_fields`, naming the path.
7. **Vendor and Page hold lists.** A Vendor's `contractingEntity` becomes `contractingEntities`: one or more keys, none twice, required. A policy Page's `appliesTo` becomes the same kind of list, required for a policy and refused for any other kind. "Both" is now two keys.
8. **The instance seeds the list and maps old values.** The instance settings hold `starterContractingEntities` (key and name) and `legacyContractingEntities` (each old value and the keys it becomes). `make seed` creates a missing starter by key and never renames one. It then converts each record still in the old form. Each conversion writes a new revision by the operator on the CLI, with a change summary, in its own transaction (ADR-0013). An old value the map does not name stops the seed before anything is converted, with the record id and the value named. So does a mapped key with no entry, archived or not, such as a starter skipped because another entry has its name. Otherwise the record would hold a key nothing describes, and a later entry made with that key would take it over.

## Consequences

### Positive

- A platform admin adds a company in the app. No deploy.
- A contract held by two or more entities is a list, not a special value.
- Agents learn the values from `contracting_entities_list` and the marker in `type_describe`.

### Negative

- The type schema no longer lists the allowed values. A client must read the list.
- A screen that shows a marked field reads the list as well as the type.

### Risks

- Accepted race: the reference check reads the list before the write's transaction and takes no lock. An entry archived between the check and the commit can still be newly added to a record. The Person check has the same pattern. Both are accepted as low impact for an internal tool; the record keeps a key that names a real, archived entry.
- A database restored from before the conversion holds old values again. Running `make seed` converts them.

## Alternatives considered

### Keep the list in the instance settings

It keeps a deploy for each new company, and keeps `both` as a value. Rejected.

### A list per workspace, like tags

A contract's legal entity does not depend on which workspace the vendor sits in (decision 45). One organisation-wide list matches that.

### Store names instead of keys

A rename would then change every record. Keys keep records stable, and the name is read from the list.

## References

- VEL-601
- ADR-0020, which put the values in the instance settings first
- `src/server/services/contractingEntities.ts`, `src/server/db/convertContractingEntities.ts`
