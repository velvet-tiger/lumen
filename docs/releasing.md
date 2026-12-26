---
title: Publish a release
description: How to version, check and publish Lumen's npm packages, and what the changelog must tell an app's developer.
status: active
updated: 2026-12-26
type: Guide
related:
  - adr/0032-lumen-as-npm-packages.md
  - ../packages/server/CHANGELOG.md
---

# Publish a release

Publishing is public and cannot be undone. npm never accepts the same version twice. So the owner approves each first publish: the fork, the first 0.x release and 1.0. **An agent never runs `npm publish`.** The owner runs it, from their own npm account. Never put an npm token in this repository.

0.1.0 is prepared: steps 1 to 3 of "Publish" are done. Nothing is on npm yet.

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

The example is 0.1.0. Run each step from the repository root, on `main`, with nothing uncommitted.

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

4. Check that the date in the changelog is today's. Commit as `VEL-n: Release 0.1.0`, and merge to `main`.

5. On `main`, make the files to publish. The first command must print nothing. The second prints the commit: keep it for step 8.

   ```bash
   git status --porcelain -- packages verify-packages.ts build-package.ts package-lock.json
   git rev-parse HEAD
   npm ci
   KEEP_VERIFY_FOLDER=1 make verify-packages
   ```

   It must end with `verify-packages passed`, then `kept` and a folder. The tarballs in that folder are the ones it tested. **Publish those, and never pack again**: a new build has been tested by nothing. Put the folder in your shell:

   ```bash
   release=/the/folder/it/printed
   ```

6. Look at what goes out. This publishes nothing. Leave the fork out here and in step 7 if it did not change:

   ```bash
   for file in "$release"/velvet-tiger-*.tgz; do npm publish --dry-run "$file"; done
   ```

7. **The owner publishes**, in this order. The server cannot be installed before the fork it names is on npm:

   ```bash
   npm login
   npm publish "$release"/velvet-tiger-better-auth-oauth-provider-1.7.2801.tgz
   npm publish "$release"/velvet-tiger-lumen-server-0.1.0.tgz
   npm publish "$release"/velvet-tiger-lumen-web-0.1.0.tgz
   ```

   A line such as `+ @velvet-tiger/lumen-server@0.1.0` means npm accepted the file. A new package can answer "not found" for some minutes after that. Wait, and do not publish again.

8. Tag the commit from step 5, by its hash. `main` may have moved since:

   ```bash
   git tag v0.1.0 <commit>
   git push origin v0.1.0
   ```

9. Follow the two packages' READMEs in an empty folder, installing from npm. This is the only test of what people get. `make verify-packages` installs what it packed, from a registry of its own, and never asks npm for these packages.

10. Add an empty "Unreleased" section to the changelog. Update [the state tracker](../apps/literad/docs/plans/state-tracker.md).

## If a release is bad

Publish a fixed patch. Then mark the bad version, so npm warns anyone who installs it:

```bash
npm deprecate @velvet-tiger/lumen-server@0.1.0 "Use 0.1.1. This version has a fault."
```

Do the same for the web package. Do not unpublish: an app that has the version in its lockfile could no longer install.
