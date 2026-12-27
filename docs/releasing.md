---
title: Publish a release
description: How to version, check and publish Lumen's npm packages, and what the changelog must tell an app's developer.
status: active
updated: 2026-12-28
type: Guide
related:
  - adr/0032-lumen-as-npm-packages.md
  - ../packages/server/CHANGELOG.md
---

# Publish a release

Publishing is public and cannot be undone. npm never accepts the same version twice. **Pushing a release tag publishes**, as soon as every check passes. Nobody is asked again.

So only the owner pushes a `v*` tag, or runs the Publish workflow with "dry run" off. **An agent never does either, and never runs `npm publish`.**

[`publish.yml`](../.github/workflows/publish.yml) publishes from GitHub Actions. It signs in to npm by trusted publishing, so there is no npm token. Never put one in this repository. npm shows each release's provenance: the commit and the workflow run it came from.

## The packages

| Package | Version | Released |
|---|---|---|
| `@velvet-tiger/better-auth-oauth-provider` | Better Auth's version with two digits added: 1.7.2801 is the first on 1.7.28 | Only when the fork changes, and before the server that names it |
| `@velvet-tiger/lumen-server` | Semantic version | Always with the web package |
| `@velvet-tiger/lumen-web` | The server's version | Always with the server package |

The server and the UI share one version because the UI reads the server's API with no version check. A screen or panel key the server names stops the UI when the UI does not have it.

## Choose the version

| Change | Before 1.0 | From 1.0 |
|---|---|---|
| An app must change something, or may break | Minor: 0.1.0 to 0.2.0 | Major |
| Something new, and no app must change | Minor | Minor |
| A fix, and no app must change | Patch: 0.1.0 to 0.1.1 | Patch |

The public API is everything the five public entries export, the instance contract, the `lumen` command, the settings, the REST API and the MCP tools.

## Write the changelog

Rename "Unreleased" in `packages/server/CHANGELOG.md` to the version and date, such as `## 0.2.0 (2027-01-31)`. Use "Added", "Changed", "Fixed" and "Removed". Write for a developer of any app. The file is published, so it names no app and no Linear issue.

To see what changed since the last release, such as `v0.1.0`:

```bash
git diff v0.1.0 -- packages/server/src/db/migrations packages/server/src/routes/refusalStatuses.ts packages/server/src/records packages/server/src/instance packages/server/src/config.ts packages/server/src/index.ts packages/server/src/schema.ts packages/web/src/index.ts packages/server/package.json packages/web/package.json
```

**Add "When you update" if the release has any of these.** Say what the app's developer must do for each.

| Change | Why an app needs to know |
|---|---|
| A core migration | Name every core table it changes, and how. An app's own table may reference it |
| A change to the instance contract, or to an extension, provider, screen or panel interface | The app may stop compiling, or refuse to start |
| A new core refusal code | An extension that declares the same code is refused at start-up. It must rename its own |
| A field added to a core record type, or taken away | A layout must place every item. An app with its own layout for that type refuses to start until it does |
| A new or renamed setting | The server refuses to start without a required one |
| A new version of `zod`, `drizzle-orm`, `react` or a Better Auth package | An app that installs one itself must move to the same version |
| A new version of the fork | Say what it changes in sign-in or OAuth |
| A new screen or panel key, or any API change the UI relies on | The server and the UI must be released together |

## Before 1.0

- A new project outside this repository installs from npm, and uses each extension point (VEL-765).

The READMEs of 0.1.0 tell people not to run a real service on it, because an app could not say which proxy header holds a client's IP address. VEL-789 fixed that and removed the warning. The settings are not yet tried behind a real host's proxy (VEL-517).

## Publish

The example is 0.1.0. Run each step from the repository root.

1. Set the version:

   ```bash
   npm pkg set version=0.1.0 --workspace packages/server --workspace packages/web
   npm pkg set 'dependencies.@velvet-tiger/lumen-server=0.1.0' 'dependencies.@velvet-tiger/lumen-web=0.1.0' --workspace apps/literad
   ```

   Do not use `npm version` here. It updates the lockfile while the app still asks for the old version, so npm looks for that version on the registry and fails.

   Set the same version in `MCP_SERVER_INFO` in `packages/server/src/mcp/mcpServer.ts`. Then bring the lockfile in step:

   ```bash
   npm install
   ```

   `release-version.test.ts` fails if one of these is missed.

2. Write the changelog, as above. Its date is the day you publish.

3. Run every check. Each must exit with 0:

   ```bash
   npm ci
   make audit
   make test
   make typecheck
   make lint
   make build
   make verify-packages
   ```

   `make audit` is needed because `npm audit` alone never reports an advisory against the fork. `make verify-packages` fails if a packed file names an app, a path on this machine, a ticket number or a secret. If the fork changed, `make verify-packages` also proves what it holds, and compares it with npm.

4. Check that the date in the changelog is today's. Commit as `VEL-n: Release 0.1.0`, merge to `main` and push it.

5. Try it. On GitHub, open Actions, then Publish, then "Run workflow" on `main`, with "dry run" on. This publishes nothing. "Show what would be published" lists each package's files. A package npm already has is skipped.

6. **The owner tags** the release commit on `main`, and pushes the tag:

   ```bash
   git tag v0.1.0 <commit>
   git push origin v0.1.0
   ```

   The workflow stops if the tag is not the version in the packages, or the commit is not on `main`. It packs in one job, then runs every check in step 3 in another. That job must pack the same files, byte for byte. Then it publishes the packed files: the fork, the server, then the web package. The server cannot be installed before the fork it names is on npm.

7. Read the run's warnings. "npm has this version with other contents" means a package changed and its version did not, so the change was not released. Only a new version can release it.

   A new version can answer "not found" for some minutes. Wait.

8. Follow the two packages' READMEs in an empty folder, installing from npm. This is the only test of what people get. `make verify-packages` installs what it packed, from a registry of its own, and never asks npm for these packages.

9. Add an empty "Unreleased" section to the changelog. Update [the state tracker](../apps/literad/docs/plans/state-tracker.md).

### If the run fails

Run the failed jobs again from the run's page. `publish-packages.ts` skips each version npm already has, so this finishes a release that stopped halfway. If the fault is in the code and npm has none of the versions, fix it on `main`, delete the tag and tag the new commit. If npm has any of them, release a new patch.

### Release the fork alone

Give it a new version by [`REBASING.md`](../packages/better-auth-oauth-provider/REBASING.md) and merge to `main`. The owner then runs the Publish workflow on `main` with "dry run" off. The server and web versions are already on npm, so it skips them. It warns if `main` holds unreleased changes to them, which is not a fault here.

### What the workflow needs

| Where | Setting |
|---|---|
| npmjs.com, each package, Settings, Trusted Publisher | GitHub Actions. Organisation `velvet-tiger`, repository `lumen`, workflow `publish.yml`, environment `npm`, and `npm publish` allowed |
| GitHub, Settings, Environments | `npm`, limited to the branch `main` and tags `v*` |
| GitHub, Settings, Rules, a tag ruleset | Only the owner may create, update or delete `v*` tags |

**The tag ruleset is required.** Without it, anyone who can push to the repository can publish. A tag runs the workflow file of the commit it points at, so a check in that file does not stop them.

`repository` in each package's `package.json` must name this repository, or npm refuses to publish. `publish-packages.test.ts` checks it. Moving the repository, or renaming the workflow or the environment, means changing these settings too.

## If a release is bad

Publish a fixed patch. Then mark the bad version, so npm warns anyone who installs it:

```bash
npm deprecate @velvet-tiger/lumen-server@0.1.0 "Use 0.1.1. This version has a fault."
```

Do the same for the web package. Do not unpublish: an app that has the version in its lockfile could no longer install.
