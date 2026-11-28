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
2. Make yourself a workspace owner, once per workspace: `make member EMAIL=you@your-domain WORKSPACE=company ROLE=owner`. The workspaces are `company`, `nextrad` and `literad`. `ROLE` is `owner`, `editor` or `viewer`.
3. Optionally, make yourself a platform admin: `make admin EMAIL=you@your-domain`. That lets you create workspaces later (LIT-16). It gives no access to a workspace by itself.
4. Reload the app. The workspace switcher lists your workspaces.

An owner then invites other people through `POST /v1/workspaces/:slug/invitations`, which also invites their address to sign in. They accept with `POST /v1/invitations/:id/accept`. The admin screens (LIT-16) will put these in the UI.

### Sessions and taking access away

A session lasts 12 hours from sign-in. Using Lumen does not extend it, so everyone signs in with Google at least once a day.

To take someone's access away before then, delete their invitation:

```bash
make psql
```

```sql
delete from invitation where email = 'person@example.com';
```

Lumen checks the invitation again on every request that uses a session: `GET /v1/session`, which the app calls each time it loads, and every `/v1/auth` endpoint except starting sign-in, Google's callback and sign-out. The first such request after the invitation is deleted ends all of that person's sessions, clears the session cookie in their browser and answers 401. Sign-in then refuses them. Until they make such a request, their session row stays in the database, and only sign-out and starting sign-in accept it. Removing a domain from `AUTH_ALLOWED_DOMAINS` and restarting has the same effect for everyone in that domain. To end someone's sessions without removing their invitation:

```sql
delete from session where user_id = (select id from "user" where email = 'person@example.com');
```

The admin screens (LIT-16) will replace these steps.

`make help` lists every command. [`AGENTS.md`](AGENTS.md) explains them.

- Start with [`docs/index.md`](docs/index.md).
- What is built and what is next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md).
- Agents: read [`AGENTS.md`](AGENTS.md) first.

Work is tracked in Linear, project Lumen (`P-LIT-3`).
