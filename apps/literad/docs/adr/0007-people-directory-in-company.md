---
title: "ADR-0007: The people directory lives in Company, with names visible to every member"
status: superseded
date: 2026-11-29
type: ADR
supersedes: ~
superseded-by: ../../../../docs/adr/0031-person-is-an-ordinary-workspace-scoped-type.md
related:
  - ../../../../docs/adr/0006-one-generic-records-table.md
  - ../plans/plan.md
  - ../plans/state-tracker.md
---

# ADR-0007: The people directory lives in Company, with names visible to every member

## Status

Superseded by [ADR-0031](../../../../docs/adr/0031-person-is-an-ordinary-workspace-scoped-type.md) on 2026-12-15 (VEL-711). Persons now live in any workspace and follow normal scope. Kept as the record of the earlier decision.

Accepted. The owner chose the recommended options D1 to D7 on the VEL-537 plan on 2026-11-29.

## Context

Plan §5.3 says Person records live in the Company workspace, and every record's owner is a Person (plan §4). A workspace is the data boundary: a caller sees only the workspaces they are a member of (plan §3). An editor in Nextrad who is not in Company must still be able to choose an owner. Person records are personal information (plan §10), so they should not be readable by everyone.

## Decision

- **Persons live in Company only.** The service refuses a Person written in any other workspace (`person_outside_company`). Company is found by its slug, `company`, as `make seed` creates it.
- **Owners are current Persons in Company.** A Person elsewhere, or an archived one, is `invalid_owner`.
- **Names are visible to every member.** A caller who is a member of any workspace sees the name of every current Person in Company, to choose an owner. This is the one exception to membership scope for records, in `withinDirectoryNames` in the scope module. The rest of a Person's record follows normal membership: only Company members read it.
- **A Person's page lists what they own** in every workspace the reader reaches (`GET /v1/people/:id`). Records in other workspaces are never listed. The list holds current records only, at most 500, and says when it is cut short.
- **Accounts match by work email.** A Person's work email is stored in lower case and is unique among Persons, by service check and by a unique index. The page shows whether a platform account signs in with that address. Nothing links the two in storage.
- **A manager is a Person id in the fields.** It must be a current Person in Company and must not loop back. A hard delete refuses while another Person names the one being deleted. Person writes and hard deletes lock the Company workspace row, so two writes cannot both pass these checks.
- **Every Person is classified as personal information.** A type can now fix its classification (`fixedClassification`), and the service refuses any other (`classification_fixed`).

## Consequences

### Positive

- Every workspace can name an owner, and no one reads a Person's details without Company membership.
- Account matching needs no stored link that could drift.

### Negative

- Any member of any workspace can see every current Person's name.
- The manager is an id inside JSON, so the database does not check it. The service does, and VEL-528 should turn it into a link.
- Person writes are serialised on one row lock. With about five users this costs nothing.

### Risks

- A member can test whether an id is a current Person in Company by naming it as an owner. Ids are random UUIDs, so this tells them little.
- Renaming the Company workspace's slug would break the rule. Nothing in Lumen renames a slug today.

## Alternatives considered

- **Full Person records for every member.** Simpler, but it shows work email, location and dates to all three workspaces.
- **A stored account link.** Needs a column and a hook at sign-in or on save, and can drift from the email.
- **Wait for links (VEL-528) for the manager.** Would leave the field out of the directory for now.

## References

- Plan §3, §4, §5.3 and §12 decisions 22 to 26
- VEL-537 (Person type), VEL-528 (links), VEL-529 (tags, which replace a Person's capabilities field: ADR-0009)
