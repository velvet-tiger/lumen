# Moving the fork to a new Better Auth version

Do this in the same change as any Better Auth upgrade, and when `make audit` reports an advisory against the version the fork holds. `make audit` runs `npm audit`, then asks npm about that upstream version, which `npm audit` alone never does. Run it before every release too. The fork and every `better-auth` package in `packages/server/package.json` stay on one upstream version. npm does not check that: `1.7.2801` also satisfies `^1.7.29`. `fork.test.ts` does.

First check whether the fork is still needed. Better Auth 1.8 has its own fix (ADR-0019, decision 22). If the new version has it, delete this folder and depend on the original again.

The steps use 1.7.29 as the example. Run them from the repository root.

1. Take out the old files. Git keeps them.

   ```bash
   git rm -rq packages/better-auth-oauth-provider/dist packages/better-auth-oauth-provider/upstream
   mkdir -p packages/better-auth-oauth-provider/upstream
   ```

2. Get the new tarball and unpack it. Steps 2 to 6 run in the fork's folder.

   ```bash
   cd packages/better-auth-oauth-provider
   (cd upstream && npm pack @better-auth/oauth-provider@1.7.29)
   tar -xzf upstream/*.tgz --strip-components 1 package/dist package/LICENSE.md
   ```

3. Find the file that holds the code. Its name has a hash of upstream's build, so it changes. Put the new name in `lumen.patch`, then apply it:

   ```bash
   grep -l 'async function invalidateRefreshFamily' dist/*
   patch -p1 < lumen.patch
   ```

   Make any change `patch` rejects by hand, and delete the `.orig` and `.rej` files it leaves. Every caller must pass the reused token's `authorizationCodeId`. A new caller needs it too:

   ```bash
   grep -n 'invalidateRefreshFamily(' dist/*.mjs
   ```

   Then write the patch again from the two `dist/` folders:

   ```bash
   work=$(mktemp -d) && mkdir "$work/a" "$work/b"
   tar -xzf upstream/*.tgz --strip-components 1 -C "$work/a" package/dist
   cp -R dist "$work/b/"
   (cd "$work" && git diff --no-index --no-prefix a b) > lumen.patch
   ```

4. Bring `package.json` in line with the one in the tarball. Keep the fork's name, version, description, which names no version, and `repository`, which npm checks when it is published. Leave out `homepage`, `keywords`, `scripts` and `devDependencies`. The version is `1.7.2901`. A second release on the same upstream version adds one: `1.7.2902`.

5. In `README.md`, change the versions, the name of the patched file, the tarball's address and the integrity. This prints the new one:

   ```bash
   npm view @better-auth/oauth-provider@1.7.29 dist.integrity
   ```

6. Check the fork:

   ```bash
   node check-fork.ts
   ```

7. In `packages/server/package.json`, set every Better Auth package to 1.7.29 and the alias to `1.7.2901`. In the root `package.json`, set the two `overrides`, `better-auth` and `@better-auth/core`, to 1.7.29. Without them npm gives the plugins the newest `better-auth` its ranges allow, beside the server's. In `packages/server/README.md`, change the versions of the fork, `better-auth` and `@better-auth/core`. `OTHER_VERSION` in `verify-packages.ts` must name a different version. Then install from the repository root:

   ```bash
   npm install --force
   npm ci
   npm ls
   ```

   Without `--force`, npm looks for the alias on the registry while it works out Better Auth's peers, and fails until this version is published. Every later install reads the lockfile and needs no flag. `--force` also accepts other conflicts, so read the lockfile's changes. `npm ls` exits 0 even with two copies of a package, so it is not the proof. `fork.test.ts` and `betterAuthInstall.test.ts` fail on a second copy.

   The root `package.json` has the fork's folder as a development dependency, under the original name. That is what makes npm link the folder here, before and after the fork is published. Do not replace it with an `overrides` entry for the fork. npm 11.20.0 resolves a relative path there against the wrong folder, and writes links that go nowhere.

8. Run `make typecheck`, `make test`, `make audit` and `make verify-packages`. In `packages/server/src/routes/oauth.test.ts`, one test covers each of the three patched calls: reuse after the window, revoking a token that is already rotated or revoked, and losing the race to revoke a live one. A call that upstream adds has no test until you write one.
