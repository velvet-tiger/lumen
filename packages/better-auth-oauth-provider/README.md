# @velvet-tiger/better-auth-oauth-provider

A fork of [`@better-auth/oauth-provider`](https://www.npmjs.com/package/@better-auth/oauth-provider) 1.7.28, with one change. `@velvet-tiger/lumen-server` depends on it. It is not an official Better Auth package.

## What differs, and why

**Reusing a refresh token ends only that token's connection.** A person can approve the same client more than once, and each approval has its own tokens. In 1.7.28, reusing a rotated refresh token deletes every refresh token of that person and client, with the access tokens linked to them. So one reuse ends all of the approvals.

The fork gives `invalidateRefreshFamily` the reused token's `authorizationCodeId`, and its deletes match that too. The same applies to revoking a token that is already rotated or revoked. A token with no `authorizationCodeId` gets upstream's behaviour.

Better Auth reported this as [#12154](https://github.com/better-auth/better-auth/issues/12154) and fixed it another way for 1.8, in [#12754](https://github.com/better-auth/better-auth/pull/12754). This fork ends when Lumen moves to 1.8.

**The change is to the built files, not to source.** Upstream's package holds only `dist/`, and `lumen.patch` in Lumen's repository edits one file there, `dist/authorize-QdQa8Sf6.mjs`. The type declarations are upstream's.

In `package.json`, the name, version and description are the fork's. It leaves out upstream's links, keywords, scripts and development dependencies. The dependencies, peer dependencies and exports are upstream's.

## Install it as an alias

`@better-auth/cimd` imports `@better-auth/oauth-provider` by that name. So install the fork under it, at an exact version:

```json
"@better-auth/oauth-provider": "npm:@velvet-tiger/better-auth-oauth-provider@1.7.2801"
```

`@velvet-tiger/lumen-server` does this for you. Put the same line in your own `package.json` if your app, or another package's peer dependency, asks for the original. Otherwise npm installs the original beside the fork. Lumen's server still loads the fork, but `@better-auth/cimd` loads the original. `npm ls @better-auth/oauth-provider` must show only the fork.

`npm audit` looks up the fork's own name. It does not report an advisory against `@better-auth/oauth-provider`, so watch Better Auth's advisories yourself.

## Versions

The version is upstream's, with two more digits for the fork's release. `1.7.2801` is the first release on 1.7.28, and `1.7.2802` would be the second. The first on 1.7.29 would be `1.7.2901`.

- It satisfies `^1.7.28`, which `@better-auth/cimd` asks for. A prerelease such as `1.7.28-lumen.1` does not, and npm then installs an unpatched second copy.
- It is never a version upstream has. npm compares only the version, so a fork numbered `1.7.28` could be replaced by the original without a word.

## Where the files come from

| Upstream | |
|---|---|
| Package | `@better-auth/oauth-provider` 1.7.28, from npm |
| Tarball | `https://registry.npmjs.org/@better-auth/oauth-provider/-/oauth-provider-1.7.28.tgz` |
| Integrity | `sha512-kED0jIJSs1sjm4cVkPVzSIYIqJXDYsfPaqMpKyVQgG+A85tCpMucBkhjvgjs2xtn5KBycF+nw34OZO4sahNBeg==` |

Lumen's repository keeps that tarball. In the fork's folder there, `node check-fork.ts` applies the patch to it and compares every file. It needs no network. To check the sha512 against npm:

```bash
npm view @better-auth/oauth-provider@1.7.28 dist.integrity
```

## Licence

MIT, as upstream. `LICENSE.md` is Better Auth's own notice.
