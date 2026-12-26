# Changelog

What changed in each release of `@velvet-tiger/lumen-server` and `@velvet-tiger/lumen-web`. The two always have the same version, and are released together.

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version such as 0.2.0 may break your app, and a patch such as 0.1.1 does not. From 1.0, only a major version may.

**Read "When you update" for every version between yours and the new one.** A release without that part needs only the steps in "Update Lumen" in the server's README.

## Unreleased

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
