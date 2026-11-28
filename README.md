# Lumen

The internal context layer for Literad and Nextrad: the handbook, vendors, projects, systems and people, in one place, for people and agents.

**Status:** early build. The app scaffold runs, people can sign in with Google, and workspaces exist. There are no records yet.

## Run it locally

Needs Node 24 or later and Docker.

```bash
make setup
```

```bash
make dev
```

`make dev` refuses to start until `.env` has the sign-in settings. If your `.env` predates sign-in, copy the sign-in block from `.env.example` into it.

### Set up Google sign-in

The placeholders in `.env.example` let the API start, but Google rejects them. To sign in locally:

1. In Google Cloud console, open APIs & Services, then Credentials.
2. Create an OAuth client ID of type "Web application".
3. Add `http://localhost:5173` under "Authorised JavaScript origins".
4. Add `http://localhost:5173/v1/auth/callback/google` under "Authorised redirect URIs". It must match `BETTER_AUTH_URL` followed by `/v1/auth/callback/google`.
5. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Never commit them.
6. Set `AUTH_ALLOWED_DOMAINS` in `.env` to your Google Workspace's primary domain, lowercase. To allow addresses on a secondary domain of that Workspace, list it as well, comma-separated.
7. Invite yourself: `make invite EMAIL=you@your-domain`.
8. Run `make dev`, open `http://localhost:5173` and choose "Sign in with Google".

Only invited addresses in an allowed domain can sign in. Personal Google accounts are refused.

### Give yourself a workspace

A fresh database has no workspaces, so the app says you are not in any. After you have signed in once:

1. Create the three workspaces: `make seed`. Re-running it changes nothing.
2. Make yourself a workspace owner, once per workspace: `make member EMAIL=you@your-domain WORKSPACE=company ROLE=owner`. The workspaces are `company`, `nextrad` and `literad`. `ROLE` is `owner`, `editor` or `viewer`. The first member of a workspace must be an owner. `make member` leaves an existing different role alone unless you add `CHANGE=yes`. A workspace with members always keeps at least one owner.
3. Optionally, make yourself a platform admin: `make admin EMAIL=you@your-domain`. That lets you create workspaces later (LIT-16). It gives no access to a workspace by itself.
4. Reload the app. The workspace switcher lists your workspaces.

An owner then invites other people through `POST /v1/workspaces/:slug/invitations`, which also invites their address to sign in. They accept with `POST /v1/invitations/:id/accept`. An invitation lasts 48 hours. Cancelling one also removes the person's sign-in invitation if that was all it was for. The admin screens (LIT-16) will put these in the UI.

### Sessions and taking access away

A session lasts 12 hours from sign-in. Using Lumen does not extend it, so everyone signs in with Google at least once a day.

To take someone's access away before then:

```bash
make revoke EMAIL=person@example.com
```

This marks their invitation revoked and ends all of their sessions at once. They cannot sign in again, and inviting the address again, to sign in or to a workspace, is refused. Their workspace roles are kept. To let them back in with those roles:

```bash
make reinstate EMAIL=person@example.com
```

Do not delete the `invitation` row instead. A later invitation from any workspace owner would then let the person back in with all their old roles.

Lumen checks the invitation on every request that uses a session: `GET /v1/session`, the workspace routes, and every `/v1/auth` endpoint except starting sign-in, Google's callback and sign-out. Removing a domain from `AUTH_ALLOWED_DOMAINS` and restarting ends the sessions of everyone in that domain on their next such request, clears the session cookie and answers 401.

The admin screens (LIT-16) will replace these steps.

`make help` lists every command. [`AGENTS.md`](AGENTS.md) explains them.

- Start with [`docs/index.md`](docs/index.md).
- What is built and what is next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md).
- Agents: read [`AGENTS.md`](AGENTS.md) first.

Work is tracked in Linear, project Lumen (`P-LIT-3`).
