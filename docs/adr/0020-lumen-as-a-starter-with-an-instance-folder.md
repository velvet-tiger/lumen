---
title: "ADR-0020: Lumen as a starter, with each adopter's choices in an instance folder"
status: superseded
date: 2026-12-02
type: ADR
supersedes: ~
superseded-by: 0032-lumen-as-npm-packages.md
related:
  - 0006-one-generic-records-table.md
  - ../../apps/literad/docs/adr/0007-people-directory-in-company.md
  - 0010-type-declared-list-sorts-and-columns.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0020: Lumen as a starter, with each adopter's choices in an instance folder

## Status

Superseded by [ADR-0032](0032-lumen-as-npm-packages.md) on 2026-12-22. The owner chose npm packages over fork and merge (decision 181). The instance contract built under this ADR carries over as the package's extension surface. The text below is kept as it was.

Originally: proposed. Nothing here is decided. Steps 1 to 6 of the proposed order of work are built and tested (VEL-584 to VEL-589). The owner asked on 2026-12-02 for this option to be written up. Its work is VEL-584 to VEL-591.

Note: [ADR-0025](0025-contracting-entities-as-a-managed-list.md) moved contracting entities from the instance settings to data. The instance now holds only the starter entries and a map from old values.

## Context

Lumen was built as Literad's internal context layer. The owner wants others to be able to build on it and still take Lumen's updates.

Most of the engine is already generic. One `record` table holds every type (ADR-0006), so a new type needs no migration. The record screens read types, fields, sorts and columns from the types API (ADR-0010). Configuration goes through `src/server/config.ts`.

Literad's own choices are in the same files as that engine. An adopter would have to edit those files to set up their instance. Each edit then conflicts with the next upstream change to the same file. A survey of the code on 2026-12-02 found these instance choices in core files:

| Choice | Where it is now |
|---|---|
| Which record types exist | `src/server/records/registry.ts`, a fixed list |
| Rail sections, in order | `src/web/shell/sections.ts` |
| Which section lists which type | `src/web/records/recordSections.ts` |
| The workspace that holds every Person | `PERSON_DIRECTORY_SLUG = 'company'` in `src/server/records/personType.ts`, and again as `'company'` in `src/web/records/recordSections.ts` |
| Seeded workspaces: Company, Nextrad, Literad | `SEED_WORKSPACES` in `src/server/db/seedWorkspaces.ts` |
| Starter tags, including "Clinical operations" | `STARTER_TAGS` in `src/server/db/seedTags.ts` |
| Contracting entities: `literad`, `nextrad`, `both` | `CONTRACTING_ENTITIES` in `src/server/records/vendorType.ts`, used by the Vendor and Page types |
| An error message naming the three workspaces | `src/server/services/workspaces.ts` |
| Name and mark | `src/web/shell/LumenMark.tsx` and the tokens in `src/web/styles.css` |

Two more things stop a clean update path:

- **Migrations.** Drizzle generates one numbered sequence from one schema barrel into `src/server/db/migrations`. An adopter's own migration would take a number that a later upstream release also uses.
- **Docs.** `AGENTS.md`, `CLAUDE.md`, the plan, the state tracker and several ADRs describe Literad's instance. ADR-0001 and ADR-0007, for example, are Literad decisions, not starter decisions.

## Decision

Proposed:

1. **Lumen stays one repository and becomes the upstream starter.** An adopter forks it, or copies it from a template, and takes updates with `git merge` from upstream.
2. **Each instance's choices live in `src/instance/`.** Upstream ships a default instance there. Core code reads from it and never names a workspace, entity, tag or brand. An adopter edits only `src/instance/` and their own docs. Upstream changes to `src/instance/` are rare and listed in the release notes.
3. **The instance folder declares:**
   - the record types to register, chosen from the core types plus the instance's own;
   - the rail sections and their order;
   - the slug of the workspace that holds every Person;
   - the workspaces and starter tags that `make seed` creates;
   - instance-specific field values, such as contracting entities;
   - the product name and mark.
4. **The UI reads sections from the server.** The types API, or a small instance endpoint, says which sections exist and which type each lists. This removes the second copy of the section map and of `'company'` in the web code. It also keeps the rule that the UI and agents use the same API.
5. **Instances add types, not tables.** A type needs no migration (ADR-0006). If an instance truly needs a table, its migrations go in a separate folder that runs after core's. Core migrations stay one sequence owned by upstream.
6. **Literad's Lumen becomes the first instance.** Its workspaces, entities, tags and docs move into its instance folder and instance docs. The upstream default instance holds neutral examples.
7. **Docs split in two.** Starter docs ship upstream: architecture, starter ADRs and the type registry guide. Instance docs belong to the adopter: their plan, state tracker, instance ADRs and agent instructions.
8. **Upstream publishes releases.** Tagged versions, a changelog, and upgrade notes for every release that has a migration, a change to the instance contract, or a change to the files in `patches/`.

### Proposed order of work

Each step has its own issue, in the Lumen project.

1. Define the instance contract as a typed module in `src/instance/`, and move Literad's values into it. No behaviour changes. (VEL-584)
2. Point core at the contract: the registry, the Person directory slug, seeding, contracting entities and the workspace error message. (VEL-585)
3. Serve sections from the server and remove `sections.ts` and the section map from the web code. (VEL-586)
4. Move the name and mark behind the contract. (VEL-587)
5. Make core tests run against a fixture instance, so they stop asserting Literad facts. (VEL-588)
6. Add the separate instance migrations folder, and its order relative to core. (VEL-589) Built: `src/instance/server/db/` holds the instance schema and migrations, which run after core's and are recorded in their own table. See [docs/customisation/server.md](../customisation/server.md#add-a-table-of-your-own).
7. Split the docs into starter and instance docs. (VEL-590)
8. Write the release and upgrade process. (VEL-591)

## Consequences

### Positive

- An adopter's merge from upstream touches only files they do not edit, unless the instance contract changes.
- New types stay cheap. They need a definition and no migration.
- Literad's instance proves the contract, because it uses the same path as any adopter.

### Negative

- Every instance choice goes through an extra layer of indirection.
- Upstream has to keep the instance contract stable and version it.
- The docs split doubles the places a reader has to look.

### Risks

- An adopter who edits core files anyway gets merge conflicts. The contract has to cover what adopters need, or they will.
- The Person directory rule (ADR-0007) depends on one fixed workspace slug. Making it configurable means a renamed or missing slug breaks owner checks. The instance should be checked at start-up, and the server should refuse to start if it is invalid.
- Two instances might pick the same name for different types. This only matters if instances ever share data. Nothing plans that.
- Patches to Better Auth in `patches/` reach every adopter. A patch that fails to apply stops their install, because `postinstall` runs `patch-package --error-on-fail`.

## Alternatives considered

### Core as npm packages

Core ships as packages, and each adopter's app imports them and registers its types. Updates are `npm update`, with no merges. Not chosen for now: it needs a composable UI, migrations shipped inside a package, and a split build. That is much more work than the instance folder. If many adopters appear and merges become painful, this ADR can be superseded. The instance contract from this ADR would carry over as the package's extension surface.

### Plain fork with no instance folder

Adopters fork and edit what they need. No upstream work is required, but every update conflicts in the files listed under Context. That fails the goal.

### Configuration in environment variables or the database

Workspaces, tags and entities could be runtime settings. Record types are code (ADR-0006), so a code module keeps the instance in one place and type-checked. Runtime settings would also need an admin screen and their own audit entries.

## Open questions

- Should Google-only sign-in stay a starter default, or become an instance choice?
- Are the rules on patient data, secrets, credentials and HR data starter rules or Literad rules? This ADR assumes they stay in the starter.
- Should the Kelpie integration, when built, be core or part of an instance?
- Which licence will upstream use for adopters outside Literad?

## References

- ADR-0006 (one generic records table), ADR-0007 (people directory in Company), ADR-0010 (type-declared list sorts and columns)
- Plan §3 (workspaces), §5 (record types), §12 (decisions)
