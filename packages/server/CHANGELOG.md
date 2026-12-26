# Changelog

What changed in each release of `@velvet-tiger/lumen-server` and `@velvet-tiger/lumen-web`. The two always have the same version, and are released together.

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version such as 0.2.0 may break your app, and a patch such as 0.1.1 does not. From 1.0, only a major version may.

**Read "When you update" for every version between yours and the new one.** A release without that part needs only the steps in "Update Lumen" in the server's README.

## Unreleased

### Added

- `TRUSTED_PROXIES` and `CLIENT_IP_HEADER`, two optional settings that tell Lumen how to find a client's IP address behind a proxy. "Run behind a proxy" in the server's README explains them.

### Fixed

- A client can no longer choose its own rate limit on sign-in, or on OAuth registration, authorisation and tokens, by sending `X-Forwarded-For`. With no proxy, Lumen uses the address of the network connection. Behind a proxy, it reads a header only as the two settings allow.
- Behind a proxy that adds to `X-Forwarded-For`, each client has its own limit once `TRUSTED_PROXIES` is set. Sessions and the audit log record the same address.

### When you update

- If `BETTER_AUTH_URL` is `https`, set `TRUSTED_PROXIES` or `CLIENT_IP_HEADER`. Without either, the server starts and logs a warning, all clients share one limit on each sign-in and OAuth path, and new sessions and audit entries hold no address. This applies even if your proxy already sent one address in `X-Forwarded-For`, which 0.1.0 read without a setting.
- If `BETTER_AUTH_URL` is `http` and a proxy is in front, set one of them too. Lumen cannot detect that proxy, so it does not warn, and counts everyone behind it as one client.
- `X-Lumen-Client-IP` is now Lumen's own header. It removes any copy a client sends to the sign-in paths.

## 0.1.0 (2026-12-26)

The first release.

### Added

- The web service, the job worker and the `lumen` command, which take your app's instance: its workspaces, tags, contracting entities, record types, layouts and menu.
- Core record types: Page, Vendor, Contract, Project, System, Person, Framework, Obligation, Control and Evidence.
- Links, tags, revisions, attachments, search, an activity feed, a handbook tree, a compliance coverage view and an audit log.
- A REST API and an MCP endpoint over the same services, with API keys and OAuth for MCP clients.
- Your own tables, with migrations that run after Lumen's.
- Extensions: your own REST routes and MCP tools.
- External reference providers: your own, and one for Kelpie that is turned off until you list it.
- The UI as a React library, with your name, colours and mark, and your own screens and record panels.

### Known problems

- Do not run a real service on this version. You cannot tell Lumen which proxy header holds a client's IP address. A client can choose its own sign-in rate limit. Behind a proxy that appends to `X-Forwarded-For`, one client can lock everyone out of sign-in.
