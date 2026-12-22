---
title: "ADR-0031: Person is an ordinary workspace-scoped type"
status: accepted
date: 2026-12-15
type: ADR
supersedes: ../../apps/literad/docs/adr/0007-people-directory-in-company.md
superseded-by: ~
related:
  - ../../apps/literad/docs/adr/0007-people-directory-in-company.md
  - 0008-links-table-and-restricted-references.md
  - 0020-lumen-as-a-starter-with-an-instance-folder.md
  - ../../apps/literad/docs/plans/plan.md
  - ../../apps/literad/docs/plans/state-tracker.md
---

# ADR-0031: Person is an ordinary workspace-scoped type

## Status

Accepted. The owner decided on 2026-12-15 (VEL-711). Supersedes ADR-0007.

## Context

ADR-0007 put every Person in one workspace, the instance's person directory (Company in this instance). Every workspace could name a directory Person as an owner. To make that work, every member of any workspace could see every current Person's name. That was the one exception to workspace scope for record content. It reached owner candidates, owner names, revision owners and restricted link ends (decision 31, ADR-0008).

The owner found this wrong. A workspace is the data boundary (plan §3). A rule that lets any member read names from a workspace they are not in breaks that boundary. It also made core name one special workspace, which an instance had to configure (`personDirectorySlug`), and it needed a screen that sent people from the People section to the directory workspace.

## Decision

- **A Person lives in any workspace**, like any other record. The `person_outside_company` refusal is gone.
- **An owner is a current Person in the same workspace as the record.** A Person in another workspace, an archived Person or any other record is `invalid_owner`. A field marked as a Person picker (`x-lumen-person-picker`), such as a Vendor's reviewer, a System's access grantor or a Person's manager, follows the same rule.
- **Persons follow normal workspace scope.** The name exception is gone: `withinDirectoryNames` and the directory name reads are deleted. A Person in a workspace the caller cannot reach shows at a link's end as a plain restricted record, with its workspace and nothing else. `ownerNames` and a revision's owner name only a Person the caller can read.
- **Work email is unique within a workspace.** The unique index is on the workspace and the lower-case email, for Persons only (migration 0039). The service checks the same rule first.
- **Person writes lock the Person's own workspace row.** A manager and an email are checked within one workspace, so one workspace's lock is enough. A hard delete locks the deleted record's workspace.
- **Owner candidates are per workspace**: `GET /v1/workspaces/:slug/owner-candidates` lists the current Persons in that workspace the caller can read. The organisation-wide `GET /v1/owner-candidates` is removed.
- **`GET /v1/people/:id` finds the Person in any workspace the caller reaches**, under normal scope. Its owned records are those the caller can read.
- **The People section is an ordinary records section.** Sections no longer carry `homeWorkspace`, and the web's "records elsewhere" page is removed.
- **A Person matches Kelpie members of their own workspace's connection only.** A workspace owner's unmatched list covers that workspace's Persons.
- **A Person's page does not reveal who else has an account or a Kelpie user.** Any editor can now write a Person with any address, so the page could be used to test addresses. Two rules close that. `hasAccount` is true only when an account with the Person's work email is a member of the Person's workspace. A Person's Kelpie match is given only to owners of the Person's workspace, who may read the whole members list anyway; anyone else gets no matches. These two rules were added in the VEL-711 review, and the owner approved them on 2026-12-16 (decision 180).
- **The instance contract has no person directory.** `personDirectorySlug` is removed from the server settings. An adopter that still sets it fails start-up with an unknown key.

## Consequences

### Positive

- One scope rule for every record. No reader learns a name from a workspace they are not in.
- Core names no special workspace, so an instance sets nothing for Persons.
- The People section works the same in every workspace.

### Negative

- Editors and viewers no longer see a Person's Kelpie match, and the account line speaks only of members of the Person's workspace.
- One human may be a Person in several workspaces, with the same email in each. Nothing links those records. A change to one does not reach the others.
- A record can only be owned by someone with a Person record in its own workspace. Shared owners need a Person in each workspace.
- Existing data is not moved. In Literad's app, every Person is in Company, so a record in Nextrad or Literad owned by a Company Person keeps that owner, but any change to its owner must name a Person in its own workspace. Editing other fields does not check the owner again.

### Risks

- In Literad's app, records in Nextrad and Literad owned by Company Persons show the owner as restricted to members who are not in Company. Moving those owners is a data task for the owner, not part of VEL-711.
- An API client that called `GET /v1/owner-candidates` gets 404 until it moves to the workspace path. Lumen's own web client has moved.

## Alternatives considered

### Keep the directory, and narrow the name exception

For example, show names only to members of a workspace that already links to the Person. It keeps a special workspace and an exception to scope, which is what the owner rejected.

### A separate people table outside workspaces

It would make Persons organisation-wide on purpose. It breaks the one-generic-records-table design (ADR-0006) and still needs its own visibility rule.

## References

- VEL-711
- Plan §2, §3, §5.3, §5.4 and §12 decisions 22, 23, 31 and 176 to 179
- ADR-0007 (superseded), ADR-0008 (its Person-name rule is withdrawn), ADR-0020 (the instance contract)
