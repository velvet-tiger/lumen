---
title: "ADR-0032: Lumen as npm packages, with the instance passed in"
status: accepted
date: 2026-12-22
type: ADR
supersedes: 0020-lumen-as-a-starter-with-an-instance-folder.md
superseded-by: ~
related:
  - 0006-one-generic-records-table.md
  - 0019-oauth-for-mcp-on-the-better-auth-oauth-provider.md
  - 0020-lumen-as-a-starter-with-an-instance-folder.md
  - 0026-external-references-as-cached-snapshots-behind-providers.md
  - 0033-instance-extensions-as-operations.md
  - 0034-instance-screens-and-record-panels.md
  - ../customisation/index.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0032: Lumen as npm packages, with the instance passed in

## Status

Accepted. The owner chose the direction and seven of its terms on 2026-12-22 (decisions 181 to 187 in the plan's §12, listed under "Decided" below). The owner accepted the design and the order of work the same day (decision 188). The work is VEL-766, with one sub-issue for each step below. What is built is in the [state tracker](../../apps/literad/docs/plans/state-tracker.md).

This ADR supersedes ADR-0020's update path. ADR-0020's instance contract carries over as the package's extension surface, as ADR-0020 foresaw under "Core as npm packages".

## Context

ADR-0020 makes an adopter fork Lumen, keep their choices in `src/instance/`, and take updates with `git merge`. Steps 1 to 6 of its work are built (VEL-584 to VEL-589). Two problems remain:

- **Anything outside the contract means editing core.** An adopter who needs a screen, an MCP tool, a REST route or an external reference provider has no slot for it. Each core edit conflicts on the next merge.
- **The update path itself is unbuilt.** The docs split (VEL-590) and the release process (VEL-591) are not started, and there is no licence.

The owner wants new projects built on Lumen, and wants them to take updates from Lumen over time.

Facts checked on 2026-12-22:

| Fact | How it was checked |
|---|---|
| Core reads the instance through static imports. 18 non-test files import `src/instance/`: 10 on the server (`app.ts`, `server.ts`, `records/registry.ts`, the four seed and conversion scripts in `db/`, `services/workspaces.ts`, `services/sections.ts`, `routes/sections.ts`) and 8 in the web, for the brand | Verified by search |
| Node 26 refuses to strip types from a `.ts` file inside `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). Lumen's server has no build step today | Verified by running Node 26.12.1 against a test package |
| `patches/@better-auth+oauth-provider+1.7.28.patch` ends only the reused token's connection on refresh token reuse (ADR-0019 decision 22). It is applied by Lumen's own `postinstall` | Read the repo |
| Core tests already run against a neutral fixture instance (VEL-588) | Read the repo |
| Core has 41 migrations in `src/server/db/migrations/`, and instance migrations run after them from their own table (VEL-589) | Read the repo |
| External reference providers are a fixed list in `src/server/externalRefs/providers.ts`, holding Kelpie only. MCP tools are registered in `src/server/mcp/mcpServer.ts` from `mcp/tools/shippedTools.ts` | Read the repo |

## Decision

### Decided

The owner decided these on 2026-12-22:

1. **Lumen ships as npm packages.** An adopter's app depends on them and takes updates with `npm update`. It does not fork or merge. (Decision 181)
2. **One repository, as npm workspaces.** Lumen's packages and Literad's own app live in this repository, and Literad's app is the first consumer. (Decision 182)
3. **The packages are public on npm.** (Decision 183)
4. **The licence is MIT.** (Decision 184)
5. **The npm scope is `@velvet-tiger`.** The npm organisation `velvet-tiger` exists, and the owner confirmed on 2026-12-22 that it is ours. (Decision 185)
6. **The Better Auth OAuth provider patch ships as a published fork** under the same scope, and Lumen depends on the fork. Consumers do not patch anything. (Decision 186)
7. **Version 1.0 includes three extension points:** web screens, external reference providers, and MCP tools with REST routes. Nothing is published as 1.0 until all three are built. (Decision 187)

### Design

#### Packages and folders

| Folder | Package | Holds |
|---|---|---|
| `packages/server/` | `@velvet-tiger/lumen-server` | The server, worker, services, routes, MCP endpoint, migrations, the instance contract's types and parsers, and the `lumen` command |
| `packages/web/` | `@velvet-tiger/lumen-web` | The React UI as a library, its styles and the web half of the contract |
| `packages/better-auth-oauth-provider/` | `@velvet-tiger/better-auth-oauth-provider` | The 1.7.28 fork with Lumen's patch, keeping Better Auth's MIT notice |
| `apps/literad/` | Not published | Literad's instance, its Docker setup, `.env`, Makefile and instance docs |

These are new top-level folders, which the owner approved with this ADR.

#### The instance is passed in

Core stops importing `src/instance/`. The consumer calls core with its instance:

```ts
// apps/literad/server.ts
import { startLumenServer } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

await startLumenServer({ instance })
```

The instance holds what `src/instance/` holds today: settings, record types, layouts, sections, brand, and the instance's own schema and migrations folder. Core checks the whole instance at start-up, as it does now, and refuses to start on a bad value. The fixture instance becomes a normal instance object that the core tests pass in, so the Vitest import redirect goes away.

The worker, migrations, seed and the account commands take the instance the same way, through `startLumenWorker({ instance })` and the `lumen` command, which reads the instance from a path in the consumer's config.

#### The three extension points

Every extension keeps Lumen's rules. REST, MCP and the UI share one service layer. Every workspace-owned row is read through `workspaceScope`. Every write is audited in its own transaction.

- **MCP tools and REST routes.** An instance declares an extension with a namespace, its services, its REST routes and its MCP tools. Routes mount under `/v1/ext/<namespace>/`, behind the same session, API key, rate limit and Origin checks as core routes. Tools go through the same wrapper as core tools, so `workspace_id`, provenance and cancellation apply. Every MCP tool must have a REST route over the same service, so no behaviour is MCP-only. An extension's services get a `Caller` and the scoped data-access helpers. They get no unscoped database handle. [ADR-0033](0033-instance-extensions-as-operations.md) has the interface.
- **External reference providers.** An instance passes provider declarations and factories beside Kelpie's. The registry checks types against the combined list. Kelpie stays in core as a built-in provider that an instance turns on. A provider that must store a secret needs its own ADR, as the rule on secrets requires. Built on 2026-12-22 (VEL-763). [ADR-0026](0026-external-references-as-cached-snapshots-behind-providers.md#providers-from-an-instance) has the interface, which the owner confirmed on 2026-12-22.
- **Web screens.** An instance's rail can name a section that `shows` a `screen` by key, and a type's layout can place a `panel:<key>` item. The web package takes a map from key to React component. Screens and panels call the API through the web package's client. There are no UI-only endpoints. Built on 2026-12-22 (VEL-764). [ADR-0034](0034-instance-screens-and-record-panels.md) has the interface, which the owner confirmed on 2026-12-23.

#### Build, migrations and commands

- Each package compiles to JavaScript and `.d.ts` files in `dist/`. Source stays erasable TypeScript, and the repo's own code still runs with type stripping in development, through the `lumen-source` export condition.
- A consumer names its instance in its own `package.json`: `"lumen": { "instance": "./src/server/instance.ts", "schema": "./src/server/db/schema.ts" }`. `lumen` checks that key, loads `.env.local` and then `.env`, and never overrides a variable already set.
- `drizzle-kit` is an optional peer dependency. Only `db-generate-instance` needs it. The command passes on `--custom` and `--name`, and refuses any other argument.
- `migrationsFolder` is optional. An instance with no tables leaves it out, and `lumen migrate` skips the instance's step. When it is given, its journal must be readable, or nothing starts. Only `lumen db-generate-instance` accepts a folder that does not exist yet, and creates it with its journal. A `schema` in the config with no `migrationsFolder` is refused by every command.
- The docs show `npx --no-install lumen`. Plain `npx lumen` in a folder without the package can fetch an unrelated npm package of that name.
- Core's migrations ship in the server package. `lumen migrate` applies core's migrations, then the instance's, then pg-boss's, as `make migrate` does now.
- `lumen` replaces the script-running `make` targets: `migrate`, `seed`, `invite`, `admin`, `bootstrap`, `member`, `revoke`, `reinstate` and `db-generate-instance`. Docker and `make up` move to the consumer's app.
- The server package depends on Better Auth at exact versions, as today. Consumers do not choose its version.

#### Versions and releases

- Semantic versions, starting at 0.x. 1.0 ships when the three extension points are built (decision 187).
- The instance contract and the extension interfaces are the public API. Changing them in a breaking way is a major version once past 1.0.
- Every release has a changelog entry. A release with a core migration, a contract change or a fork change has upgrade notes. VEL-591 now covers this. The process is in [`docs/releasing.md`](../releasing.md), written on 2026-12-23. Nothing has been published through it yet.
- The published files are `dist/`, the migrations inside it, the `lumen` bin, the licence and a README. Lumen's internal docs, plan and ADRs are not published.

#### Docs

Starter docs move with the packages: architecture, the customisation guides rewritten for the package, and the extension guides. Literad's plan, state tracker and instance choices move to `apps/literad/`. VEL-590 now covers this.

Built on 2026-12-23. Lumen's docs stay in `docs/`, and are written for any app. Literad's are in `apps/literad/docs/`: the plan, the state tracker, its product and compliance choices, ADR-0001 and ADR-0007. Every other ADR stays with Lumen. The numbers did not change (decision 195).

### Order of work

Each step is its own issue and has its own plan.

1. Check the `@velvet-tiger` scope is free on npm, and add the MIT licence. (VEL-757)
2. Pass the instance in: remove the 18 static imports, and make the fixture instance a passed-in object. The behaviour stays the same. (VEL-758)
3. Move the code into `packages/server/`, `packages/web/` and `apps/literad/` as npm workspaces. (VEL-759)
4. Add the build to `dist/` for both packages, and the `lumen` command. (VEL-760)
5. Publish the Better Auth fork and switch to it. Remove `patch-package` and `patches/`. (VEL-761)
6. Extension point: MCP tools and REST routes. (VEL-762)
7. Extension point: external reference providers, with Kelpie as a built-in. (VEL-763)
8. Extension point: web screens and record panels. (VEL-764)
9. Split the docs (VEL-590) and write the release process (VEL-591).
10. Publish 1.0. (VEL-765)

## Consequences

### Positive

- An adopter takes updates with `npm update` and never merges core.
- An adopter can add screens, tools, routes and providers without editing core.
- Literad's app uses the same public surface as any adopter, so the surface is proved by use.
- The core tests no longer need an import redirect.

### Negative

- Lumen needs a build step, which it does not have today.
- The extension interfaces become a public API that has to stay stable.
- Releases need a changelog and upgrade notes every time.
- 1.0 waits for all three extension points (decision 187), so the first usable release is further off than with a phased plan.

### Risks

- **Public code.** The repository and packages must hold no patient data, secrets, credentials or HR data, and no Literad-only detail in published files. The `files` list in each package decides what ships.
- **The fork falls behind.** The Better Auth fork must be rebased for every Better Auth upgrade. Sending the fix upstream would let it be dropped.
- **Extensions weaken isolation.** An extension's code runs inside Lumen with the database. The scoped helpers lower the risk, but nothing stops an extension that imports Drizzle directly. Code review is the guard.
- **Instance migrations against core tables.** An instance table that references a core table can break on a core release. Upgrade notes must name every change to a core table.
- **Test-only tarballs until step 5.** The Better Auth patch is applied by this repository's `postinstall`, which a consumer does not run. So until VEL-761, a consumer gets the unpatched OAuth provider. Each package's README says so. The READMEs also name the sign-in rate limit problem behind a proxy (VEL-511), which outlasts the patch. Nothing is published before then. *Update, 2026-12-22 (VEL-761):* the packages install the fork, and the READMEs no longer give the first reason. The rate limit problem remains. *Update, 2026-12-26 (VEL-789):* the rate limit problem is fixed by two settings, and the READMEs no longer carry the warning.
- **Advisories do not reach the fork** (added 2026-12-22, VEL-761). `npm audit` looks up the fork's own name. An advisory against `@better-auth/oauth-provider` is not reported in an adopter's app. Here, `make audit` also asks npm about the upstream version the fork holds, and fails on an advisory or a failed lookup. The release process (VEL-591) must run it.

### Questions step 4 settled

Both were checked on 2026-12-22 by experiment, with Node 26.12.1, TypeScript 7.0.2, Vite 8.4.5 and Tailwind 4.3.5. Each package was packed and installed in an empty app outside the repository.

`make verify-packages` repeats some of the checks on each run:

- The emitted JavaScript loads, and the app gets the real types with TypeScript 7, in `nodenext` and in `bundler`.
- Every package the packed files import is declared in that package's `package.json`.
- `vite build` and the dev server give Lumen's classes, the app's own and the theme's, in an app whose `.gitignore` lists `node_modules/` and `dist/`.
- The dev server serves the package and its fonts from `node_modules`.
- The built page runs in jsdom and shows the sign-in screen.

These were checked once by hand, and nothing repeats them:

- TypeScript 5.9, and an app without `allowImportingTsExtensions`.
- The failure without `skipLibCheck`.
- What is left out when the package's `@source` or the app's is removed.
- The dev server's CSS update when a class is added.

The app's files and its `npm install` lines are read from the two packages' READMEs. What the script changes or adds is a named entry in `verify-packages-app.ts`.

**Does TypeScript 7 rewrite `.ts` import paths on emit?** In `.js`, yes. In `.d.ts`, no, and that does no harm.

- With `rewriteRelativeImportExtensions`, every relative import in the emitted JavaScript names `.js`, dynamic `import()` included.
- The emitted declarations still say `from './server.ts'`. The compiler resolves that to `server.d.ts` beside it. TypeScript 7.0.2 and 5.9 both gave the app the real types, not `any`, with `nodenext` and without `allowImportingTsExtensions`. `bundler` resolution worked too.
- The app needs `skipLibCheck`. Without it, Drizzle's own types fail, because they name database drivers the app does not have. No error came from Lumen's files.

**How do a consumer's Vite and Tailwind compile the UI from `node_modules`?** They do, in `vite build` and in the dev server, given one stylesheet in the app.

- Tailwind skips `node_modules` when it looks for classes by itself. The `@source "./"` in the package's `styles.css` is explicit, so it is followed there, even when the app's `.gitignore` lists `node_modules/` and `dist/`. Removing it leaves out every class only Lumen uses, with no error.
- Tailwind also scans Vite's `root`. It finds classes in the app's screens there, and in no other folder. A screen elsewhere needs an `@source` in the app's own stylesheet. Without it, its classes are left out with no error.
- So the package exports `./styles.css`, and `mountLumen` no longer imports it. The app writes `@import "@velvet-tiger/lumen-web/styles.css"` and its own `@source` lines. Its classes can then use Lumen's design tokens, such as `bg-warning-line`, which Lumen's own screens never use.
- In the dev server, Vite pre-bundles the package, serves the fonts from `node_modules`, and updates the CSS when a class is added to an app's screen.
- **For VEL-764:** Tailwind resolves a CSS `@import` with its own fixed conditions, and ignores Vite's `resolve.conditions`. Inside this repository that import would look for `dist/`. So Literad's `main.tsx` imports the stylesheet from the script, where Vite applies `lumen-source`. Literad's screens must stay under `apps/literad/src/web/`, or its Vite config needs an alias for the stylesheet.

### Questions step 5 settled

Checked on 2026-12-22 by experiment (VEL-761), with npm 11.20.0 and Node 26.12.1. The packed server and fork were installed in empty apps outside the repository. A server on this machine stood in for npm, because the fork is not published. `make verify-packages` repeats the first and third checks on each run, and fails on a second or unpatched copy.

**Does cimd load the fork?** Yes, through an npm alias. `@better-auth/cimd` imports `@better-auth/oauth-provider` by name. The server package depends on `"@better-auth/oauth-provider": "npm:@velvet-tiger/better-auth-oauth-provider@1.7.2801"`. A default and a strict install each have one copy, the fork, and the server and cimd both load it.

**How is the fork numbered?** Upstream's version with two more digits: `1.7.2801`, then `1.7.2802`. The first on 1.7.29 is `1.7.2901`.

- `1.7.28-lumen.1` does not satisfy cimd's `^1.7.28`. A default install then gave cimd an unpatched second copy with no warning. A strict install failed.
- `1.7.28` satisfies it, but npm compares only the version. In an app that itself depended on the original 1.7.28, npm gave the server the original, with no warning. It also leaves no number for a second release.
- npm does not notice a stale fork, because `1.7.2801` also satisfies `^1.7.29`. `fork.test.ts` holds the fork and Better Auth to one version.

**What if another package in the app wants the original?**

| The app also has | Result |
|---|---|
| A package that depends on `^1.7.28` | One copy, the fork |
| A package that depends on exactly `1.7.28` | That package gets its own original. The server and cimd load the fork |
| A package with a peer dependency on `^1.7.28`, or the app's own dependency on the original | The server loads the fork. cimd loads the original |

In the last case the server, the worker and `lumen member` refuse to start. The check is `packages/server/src/auth/betterAuthInstall.ts`.

**What about `better-auth` itself?** The fork, cimd and api-key have it and `@better-auth/core` as peers, at `^1.7.28`. An app that installs the server alone gets one copy of each, at the server's version. An app that names the fork itself does not. npm then puts the newest `better-auth` at the app's root, and the plugins load that beside the server's 1.7.28. `npm ls` reports nothing.

- So an app that must name the fork also names `better-auth` and `@better-auth/core` at the server's exact versions. That applies to the tarball install today, and to an app whose other packages want the original. An app that installs the published server alone needs none of it.
- The start-up check compares all three packages, as the server and each plugin load them. Its message gives both folders and the `npm install` line that fixes it.
- In this repository the root `overrides` hold both packages to the server's version. Without them, a rebase to 1.7.29 left the plugins on 1.7.31. With them, the same rebase kept one copy, and the typecheck and the OAuth tests passed.

**Does the alias work as a workspace?** Not alone. npm does not match an alias to a workspace, and asks the registry. So the root `package.json` also has the fork's folder as a development dependency, under the original name. npm then links the folder for everything here. `npm ci` and `npm install` need no flag. Working out a new tree, as a Better Auth upgrade does, needs `npm install --force` until that version of the fork is on npm. An `overrides` entry for the fork was tried and left links that go nowhere.

## Alternatives considered

### Keep ADR-0020's fork and merge

This is the path built so far. Not chosen. It leaves no slot for screens, tools, routes or providers, so adopters would edit core and conflict on merge.

### Separate repositories for the packages and Literad's app

This would prove the adopter path more strictly. Not chosen (decision 182). Every core change would need a publish before Literad could use it.

### Private registry or git dependencies

Not chosen (decision 183). The owner chose public npm.

### Consumers apply the Better Auth patch

Not chosen (decision 186). The patch is a security fix, and a consumer could miss it without noticing.

### Phased extension points before 1.0

The first package release would hold only the current contract, with each extension point added in a minor release. Not chosen (decision 187).

## References

- ADR-0020 (Lumen as a starter, with an instance folder), which this supersedes
- ADR-0006 (one generic records table), ADR-0019 (OAuth for MCP), ADR-0026 (external references behind providers)
- [Customisation](../customisation/index.md), the current instance contract
- Plan §12, decisions 181 to 188
