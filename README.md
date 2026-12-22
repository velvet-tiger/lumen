# Lumen

The internal context layer for Literad and Nextrad: the handbook, vendors, projects, systems and people, in one place, for people and agents.

**Status:** early build. The app scaffold runs, people can sign in with Google, and a platform admin sets up workspaces and invites people from the UI. There are no records yet.

## Run it locally

Needs Node 24 or later and Docker.

```bash
make setup
```

```bash
make dev
```

`make dev` refuses to start until `apps/literad/.env` has the sign-in settings. If yours predates sign-in, copy the sign-in block from `apps/literad/.env.example` into it.

The code is in `packages/server/`, `packages/web/` and `apps/literad/`, as npm workspaces. A clone from before that move has its `.env` at the repository root. Run `make setup` after you pull. It installs the workspaces and moves `.env` to `apps/literad/`, with its `SECRET_ENCRYPTION_KEY`. If both files exist, it changes neither and says which one is used.

Docker runs Postgres and SeaweedFS, a local S3-compatible store for attachments (ADR-0023). `make up`, which `make dev` and `make test` run first, starts both and writes their ports and the store's development keys into `apps/literad/.env.local`. Use `make`, not `docker compose` directly: the Makefile sets the project name that keeps each checkout's data apart. The API and the worker refuse to start without the `S3_*` settings.

### Set up Google sign-in

The placeholders in `apps/literad/.env.example` let the API start, but Google rejects them. To sign in locally:

1. In Google Cloud console, open APIs & Services, then Credentials.
2. Create an OAuth client ID of type "Web application".
3. Add `http://localhost:5173` under "Authorised JavaScript origins".
4. Add `http://localhost:5173/v1/auth/callback/google` under "Authorised redirect URIs". It must match `BETTER_AUTH_URL` followed by `/v1/auth/callback/google`.
5. Put the client ID and secret in `apps/literad/.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Never commit them.
6. Set `AUTH_ALLOWED_DOMAINS` in `apps/literad/.env` to your Google Workspace's primary domain, lowercase. To allow addresses on a secondary domain of that Workspace, list it as well, comma-separated.
7. Make yourself the first platform admin: `make bootstrap EMAIL=you@your-domain`. It invites the address, and your first sign-in makes you a platform admin. Use `make invite` instead for anyone else.
8. Run `make dev`, open `http://localhost:5173` and choose "Sign in with Google".

Only invited addresses in an allowed domain can sign in. Personal Google accounts are refused.

On a server with no shell, set `BOOTSTRAP_ADMIN_EMAIL` to the first admin's address instead. While no platform admin has ever been granted, that address can sign in without an invitation and becomes a platform admin. After that the setting does nothing. The server refuses to start if the address is not in `AUTH_ALLOWED_DOMAINS`.

### Set up workspaces

A fresh database has no workspaces, so the app says you are not in any. After you have signed in once:

1. You are a platform admin if you used `make bootstrap` or `BOOTSTRAP_ADMIN_EMAIL`. To make another account one, after it has signed in once, run `make admin EMAIL=them@your-domain`. Being an admin gives no access to a workspace by itself.
2. Reload the app and choose "Open the admin screens", or "Admin" in the account menu. The page is `/admin`.
3. Create each workspace under "Create a workspace". The name suggests the short name used in the address. You become its first owner unless you pick someone else.
4. Under "Accounts", invite the first people to sign in. Once someone has signed in, open a workspace on the admin page and add them, as owner if they will run it.

A workspace's owners then manage it themselves, in its **Settings** section: invite people with a role, change roles, remove members, and resend or cancel pending invitations. Inviting someone to a workspace also invites their address to sign in. They accept under "Your invitations", on the page they see when they first sign in, or in the account menu. An invitation lasts seven days. Resending replaces it with a new one. Every member can see who is in the workspace. A workspace with members always keeps at least one owner.

The admin screens show each workspace's name, members and invitations. They give no access to its content: that needs a membership. Everything they do goes through `/v1/admin`, the same API an agent would use, and anyone who is not a platform admin gets 404 there.

The command line can do the same for a development database: `make seed` creates Company, Nextrad and Literad, with their starter tags, and `make member EMAIL=you@your-domain WORKSPACE=company ROLE=owner` gives a role. `make member` leaves an existing different role alone unless you add `CHANGE=yes`. Creating a workspace on the admin screens with the slug and name of one `make seed` wrote, before anyone has joined it, makes you its owner.

### Sessions and taking access away

A session lasts 12 hours from sign-in. Using Lumen does not extend it, so everyone signs in with Google at least once a day.

To take someone's access away before then, a platform admin chooses "Revoke" next to them on the admin page. From the command line:

```bash
make revoke EMAIL=person@example.com
```

Either way, their invitation is marked revoked and all of their sessions end at once. They cannot sign in again, and inviting the address again, to sign in or to a workspace, is refused. Their workspace roles are kept. To let them back in with those roles, choose "Reinstate", or:

```bash
make reinstate EMAIL=person@example.com
```

An admin cannot revoke their own access.

Do not delete the `invitation` row instead. A later invitation from any workspace owner would then let the person back in with all their old roles.

Lumen checks the invitation on every request that uses a session: `GET /v1/session`, the workspace and admin routes, and every `/v1/auth` endpoint except starting sign-in, Google's callback and sign-out. Removing a domain from `AUTH_ALLOWED_DOMAINS` and restarting ends the sessions of everyone in that domain on their next such request, clears the session cookie and answers 401.

`make help` lists every command. [`AGENTS.md`](AGENTS.md) explains them.

- Start with [`docs/index.md`](docs/index.md).
- What is built and what is next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md).
- Agents: read [`AGENTS.md`](AGENTS.md) first.

Work is tracked in Linear, project Lumen (`P-VEL-8`).

## Licence

MIT. See [`LICENSE`](LICENSE).
