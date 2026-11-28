# Lumen

The internal context layer for Literad and Nextrad: the handbook, vendors, projects, systems and people, in one place, for people and agents.

**Status:** early build. The app scaffold runs, and people can sign in with Google. There are no workspaces or records yet.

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
6. Set `AUTH_ALLOWED_DOMAINS` in `.env` to your Google Workspace domain or domains, lowercase and comma-separated.
7. Invite yourself: `make invite EMAIL=you@your-domain`.
8. Run `make dev`, open `http://localhost:5173` and choose "Sign in with Google".

Only invited addresses in an allowed domain can sign in. Personal Google accounts are refused.

`make help` lists every command. [`AGENTS.md`](AGENTS.md) explains them.

- Start with [`docs/index.md`](docs/index.md).
- What is built and what is next: [`docs/plans/state-tracker.md`](docs/plans/state-tracker.md).
- Agents: read [`AGENTS.md`](AGENTS.md) first.

Work is tracked in Linear, project Lumen (`P-LIT-3`).
