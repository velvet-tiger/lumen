---
title: "ADR-0017: In-memory rate limits per credential"
status: accepted
date: 2026-12-01
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0015-api-keys-belong-to-a-person.md
  - 0016-stateless-mcp-endpoint-with-bearer-tokens.md
---

# ADR-0017: In-memory rate limits per credential

## Status

Accepted on 2026-12-01 (VEL-549). The limits and the audit rule are owner decisions.

## Context

Agents and scripts call Lumen with API keys, over `/v1` and `/mcp`. A runaway agent can loop on writes as fast as the server answers. Plan §9.1 asks for rate limits per credential, with tighter limits for writes than for reads.

Lumen has about five users and runs as one service instance. Better Auth already limits sign-in by IP, in process memory (`auth/createAuth.ts`).

## Decision

Lumen counts requests per credential, in process memory, over a fixed one-minute window (`src/server/rateLimit/`).

- **The credential.** An API key counts by its key id. A signed-in person counts by account id, across all their sessions. An OAuth grant will count by its grant (VEL-550).
- **Two limits.** Every request counts against the request limit. A write also counts against the tighter write limit. On `/v1` a write is any method other than GET, HEAD or OPTIONS. On `/mcp` a write is a `tools/call` for a tool that is not read-only.

| Credential | Requests a minute | Writes a minute |
|---|---|---|
| API key | 120 | 30 |
| Signed-in person | 600 | 120 |
| OAuth grant | 120 | 30 |

- **Where.** The guards that work out the caller run the check: `requireSession`, `requireCaller` and `requireMcpCaller`. A request with a bad credential gets 401 first. `/healthz` and Better Auth's own endpoints are not counted. A cookie change that the same-origin check will refuse is not counted, so a page on another origin cannot spend a person's budget.
- **The window.** Windows line up with the clock. The server reads a monotonic clock, and the window in use never moves backwards, so a clock step does not reset or freeze counts. A refused request adds nothing to the count.
- **The answer.** Over a limit, the answer is 429 with `Retry-After` in seconds and `{ "error": "rate_limited", "retryAfterSeconds": n }`. MCP gets the same HTTP answer.
- **Audit.** The first refused request of a window writes one `rate_limit.exceeded` entry, with the limit that was hit. The actor is the credential. Later refusals in that window are logged at debug level, not audited. If the audit write fails, the failure is logged and the answer is still 429.

## Consequences

### Positive

- A looping agent is slowed to a known rate. Other keys, and the person's own browser session, are not affected.
- No table, no migration for the counts, and no database round trip on each request.
- The audit log gets at most one entry per credential, per limit, per minute.

### Negative

- Counts are lost on restart.
- A fixed window lets a burst of up to twice a limit straddle the window edge.
- The limits are constants in code. Changing them needs a release.

### Risks

- A second instance would count separately, so each limit would multiply by the number of instances. Revisit when Lumen runs more than one instance (VEL-511).
- A bad bearer token is refused before the limiter runs, so these limits do not slow down someone guessing tokens. Per-IP limits for unauthenticated requests are not part of this decision.

## Alternatives considered

### Counts in Postgres

Survives restarts and works across instances. It adds a write to every request. Not needed for one instance and five users.

### A sliding window or token bucket

Smoother at the window edge. More code for no benefit at this scale.

### One audit entry per refused request

A looping agent would fill the audit log. The log is append-only (ADR-0004), so the entries could never be cleaned up.

## References

- Plan §9.1 "Guardrails"
- VEL-549, VEL-550
