# Lumen

A **context layer** for an organisation: its handbook, vendors, contracts, projects, systems, people and compliance records, in one place. People use it in a web UI. Agents use the same content over MCP and a REST API.

Lumen comes as npm packages. You build your own app on them, with your own workspaces, record types, name and colours. You can add routes, tools and screens too.

> **For testing only.** The packages are not on npm yet. Do not run a real service on this version. The [server's README](packages/server/README.md) says why.

## Build an app on Lumen

Follow the [server package's README](packages/server/README.md#set-up-an-app). It goes from an empty folder to a signed-in page. Then the [customisation guides](docs/customisation/index.md) go further into each part.

## What is in this repository

| Folder | Holds |
|---|---|
| [`packages/server/`](packages/server/README.md) | `@velvet-tiger/lumen-server`: the API, the MCP endpoint, the worker, the migrations and the `lumen` command |
| [`packages/web/`](packages/web/README.md) | `@velvet-tiger/lumen-web`: the UI |
| [`packages/better-auth-oauth-provider/`](packages/better-auth-oauth-provider/README.md) | Lumen's fork of Better Auth's OAuth provider |
| [`apps/literad/`](apps/literad/README.md) | Literad's app. It is also how you run Lumen while you work on it |
| [`docs/`](docs/index.md) | How Lumen is built, and why |

## Work on Lumen

You need Node 24 or later and Docker.

```bash
make setup
```

```bash
make dev
```

`make dev` runs Literad's app. To sign in, set up a Google client first: see [`apps/literad/README.md`](apps/literad/README.md#set-up-google-sign-in).

Before you commit, run `make test`, `make typecheck` and `make lint`. `make help` lists every command, and [`AGENTS.md`](AGENTS.md) explains them. Agents read that file first.

## Licence

MIT. See [`LICENSE`](LICENSE).
