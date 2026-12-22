---
title: Publish a release
description: How to version, check and publish Lumen's npm packages, and what the changelog must tell an app's developer.
status: active
updated: 2026-12-23
type: Guide
related:
  - adr/0032-lumen-as-npm-packages.md
  - ../packages/server/CHANGELOG.md
---

# Publish a release

Publishing is public and cannot be undone. npm never accepts the same version twice. So the owner approves each first publish: the fork, the first 0.x release and 1.0. **An agent never runs `npm publish`.** The owner runs it, from their own npm account. Never put an npm token in this repository.

Nothing is published yet.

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

## Before the first publish

These are open. Each needs the owner.

1. **Confirm ADR-0034** (screens and panels). It is proposed, and its interface is part of the public API.
2. **Approve publishing the fork**, then the first 0.x release.

Then, once:

1. In `packages/server/README.md`, take out "Pack the packages". Change the install in "Start the app" to `npm install --save-exact @velvet-tiger/lumen-server`, and delete the two paragraphs about tarballs. In `packages/web/README.md`, install `@velvet-tiger/lumen-web` by name, and take out "not on npm yet". Change the same words in `README.md` and `AGENTS.md`.
2. `verify-packages.ts` reads the install lines in those READMEs and looks for tarballs. Make it accept a package by its name, and still install the tarball it packed. It must test what is about to be published.
3. Take `"private": true` out of the three `package.json` files in `packages/`. Leave it in the root's and the app's.

## Before 1.0

- Settle the two findings in VEL-768 that touch the public API.
- The three extension points are built (decision 187).
- A new project outside this repository installs from npm, and uses each extension point (VEL-765).

The server's README tells people not to run a real service on it, until an app can say which proxy header holds a client's IP address (VEL-511). Settle that before 1.0, or ask the owner whether 1.0 may go out with the warning.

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

2. Write the changelog, as above.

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

   `make audit` is needed because `npm audit` alone never reports an advisory against the fork. `make verify-packages` fails if a packed file names an app, a path on this machine or a secret. If the fork changed, `node packages/better-auth-oauth-provider/check-fork.ts` proves what it holds.

4. Commit as `VEL-n: Release 0.1.0`, and merge to `main`.

5. Pack from that commit, into an empty folder. Leave out the fork if it did not change:

   ```bash
   release=$(mktemp -d)
   npm run build
   npm pack --pack-destination "$release" --workspace packages/better-auth-oauth-provider --workspace packages/server --workspace packages/web
   ```

6. Look at what goes out. This publishes nothing:

   ```bash
   tar -tzf "$release"/velvet-tiger-lumen-server-0.1.0.tgz
   npm publish --dry-run "$release"/velvet-tiger-lumen-server-0.1.0.tgz
   ```

7. **The owner publishes**, in this order. The server cannot be installed before the fork it names is on npm:

   ```bash
   npm login
   npm publish "$release"/velvet-tiger-better-auth-oauth-provider-1.7.2801.tgz
   npm publish "$release"/velvet-tiger-lumen-server-0.1.0.tgz
   npm publish "$release"/velvet-tiger-lumen-web-0.1.0.tgz
   ```

8. Tag the commit:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

9. Follow the two packages' READMEs in an empty folder, installing from npm. This is the only test of what people get.

10. Add an empty "Unreleased" section to the changelog. Update [the state tracker](../apps/literad/docs/plans/state-tracker.md).

## If a release is bad

Publish a fixed patch. Then mark the bad version, so npm warns anyone who installs it:

```bash
npm deprecate @velvet-tiger/lumen-server@0.1.0 "Use 0.1.1. This version has a fault."
```

Do the same for the web package. Do not unpublish: an app that has the version in its lockfile could no longer install.
