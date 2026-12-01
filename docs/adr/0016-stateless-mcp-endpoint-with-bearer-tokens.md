---
title: "ADR-0016: A stateless MCP endpoint that takes bearer tokens only"
status: accepted
date: 2026-12-01
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0013-revisions-as-full-copies.md
  - 0015-api-keys-belong-to-a-person.md
---

# ADR-0016: A stateless MCP endpoint that takes bearer tokens only

## Status

Accepted on 2026-12-01 (VEL-543). The workspace argument rule and the rule on audit entries for reads are owner decisions.

## Context

Agents read and maintain Lumen over MCP (plan §7.3). The endpoint runs on the same Hono service as the UI and the REST API, and it must call the same services. Today the only agent credential is a person's API key (ADR-0015). OAuth for MCP clients comes later (VEL-550).

An API key reaches every workspace its person is in. Most people are in more than one workspace, so almost every key does too.

## Decision

1. **Streamable HTTP at `/mcp`, stateless.** The official TypeScript MCP SDK v2 (`@modelcontextprotocol/server`, pinned at exactly 2.4.0 because it parses untrusted input), with its `WebStandardStreamableHTTPServerTransport` and `sessionIdGenerator: undefined`. Each POST builds a fresh `McpServer` whose tools close over that request's caller. Answers are JSON, not SSE streams. GET and DELETE are session operations, so they answer 405 with `Allow: POST`. Every answer has `Cache-Control: no-store`. The server does not advertise `tools.listChanged`: the tool list is fixed at boot, and with no GET stream it could never send the notification.
2. **Bearer tokens only.** The `Authorization: Bearer` header is the only credential. The scheme name is matched in any letter case (RFC 7235), here and on `/v1`. A session cookie alone is refused, because a browser sends it on its own. A request with no credential gets `WWW-Authenticate: Bearer realm="lumen"`. A request whose credential is refused, malformed or unknown or revoked, also gets `error="invalid_token"`. Verifiers are a list (`src/server/mcp/mcpCredential.ts`), so OAuth access tokens (VEL-550) slot in as a second one. A key is refused when its person may no longer sign in, by the same rule a session cookie is re-checked against (ADR-0015, amended 2026-12-01).
3. **The challenge has no `resource_metadata` yet.** Lumen has no protected resource metadata document until VEL-550. Pointing at a missing one would mislead clients.
   *Amended 2026-12-01 (VEL-550, ADR-0019):* the document now exists. Every 401 adds `resource_metadata="<public URL>/.well-known/oauth-protected-resource/mcp"` and `scope="lumen:read lumen:write"`. A write tool called by a token that may only read answers 403 with `error="insufficient_scope"`. OAuth access tokens are the first verifier, API keys the second.
4. **An Origin check.** The transport spec asks servers to check Origin against DNS rebinding. A present Origin that is not Lumen's public origin answers 403 `forbidden_origin`, before the credential is read. No Origin passes, since agents and command-line clients send none.
5. **Every workspace-scoped tool takes `workspace_id`, for every credential.** There is no hidden current workspace. The argument is the same for a credential that reaches one workspace and for one that reaches several. A tool says `scope: 'workspace'` (`src/server/mcp/mcpServer.ts`). The wrapper then adds `workspace_id` to its advertised input, resolves it against what the caller reaches now, and gives the tool the workspace. The tool list is checked at boot, and a tool that declares `workspace_id` in its own input, or a second tool with a taken name, stops the service from starting. An unknown id and an id out of reach get the same message, so the answer does not show which workspaces exist. `workspaces_list` gives the ids.
6. **Tools are thin adapters.** A tool calls a service with a `Caller` on the `mcp` surface. Write tools (VEL-545) then record the surface and the key in revisions and the audit log through the services, with no MCP code of their own.
7. **Reads record no audit entry.** Each `tools/call` writes exactly one log line with ids only: the tool name as sent (at most 100 characters), the actor kind, the account id, the key id, the workspace id when one resolved, and the outcome. A tool writes `ok`, `refused` or `error`. A call that never reached a tool gets its line from the route: `invalid_arguments` or `unknown_tool` when the SDK answered 200 with an error, and `rejected` when the transport turned the request away with another status, such as 406, 415, 400 for an unknown protocol version, or 202 for a call sent as a notification. Never an email address, never the arguments.
8. **A tool that throws answers `internal_error`.** The SDK would put the raw error message in the tool result, and a failed query's message holds its parameters. The tool boundary logs a safe message instead, like `app.onError`. Failures inside the SDK go to its `onerror`. They are logged with a safe message once the answer is known: at warn when the answer was a 4xx, since that is the client's mistake, and at error otherwise.
9. **One JSON-RPC message per request, read once, within limits.** The Origin check and authentication run before any of the body is read, as on `/v1`, so a stranger cannot make Lumen buffer a body. The route then reads the body itself, at most 8 MiB (the record routes' limit, since write tools carry a whole record), and passes it to the transport as `parsedBody`. A body that is not JSON gets JSON-RPC error -32700. A batch gets -32600 "Batches are not supported": protocol revision 2025-06-18 removed batches, and the SDK could leave a batch unanswered, such as a call sent with its own cancellation. An exchange that runs past 30 seconds answers 504, and one whose client hangs up ends too. Tools get the SDK's parse of their arguments unchanged, so a transform in a schema runs once. A workspace tool's arguments still hold `workspace_id` as sent; its context holds the checked workspace.
10. **A 504 does not mean nothing changed.** When an exchange is abandoned, the tool's `signal` aborts, but the tool may already be past the point of no return. The log gets `timeout` or `aborted` at once, and a second line with the tool's real outcome, `late_ok`, `late_refused` or `late_error`, when it finishes. The server stays open until the tool settles, or for 5 seconds at most. Write tools (VEL-545) must check `signal` before they commit and commit nothing once it has aborted. They also need idempotency keys (VEL-531), so an agent that retries after a 504 cannot write twice.

## Consequences

### Positive

- Nothing about a caller outlives its request. A key revoked, or a person removed from a workspace, changes the next request's answer.
- A tool's input does not change shape when a person joins or leaves a workspace, so a client that cached the tool list keeps working.
- Agents cannot write to the wrong workspace by relying on a default.

### Negative

- An agent with one workspace still passes `workspace_id` on every call.
- Each request builds a server and registers every tool. This is cheap at Lumen's size, but it grows with the tool count.
- No server-to-client stream, so no progress notifications. No tool needs them yet.

### Risks

- This endpoint serves 2025-era traffic only. Clients fall back to it: on 2026-12-01, Claude Code 2.1.332 connected with an API key, first sent protocol version 2026-07-28, got 400 "Unsupported protocol version", then fell back to 2025-11-25, initialised and listed two workspaces correctly. Each such fallback logs one warning. The SDK's `createMcpHandler` serves the 2026-07-28 revision as well. Moving to it is a named follow-up. It would need the caller passed through `authInfo` and the same Origin and bearer checks in front.
- Only Claude Code has connected so far. Other clients (Claude.ai connectors, ChatGPT) are VEL-553. The same check confirmed that an unauthenticated request gets 401 with `WWW-Authenticate: Bearer realm="lumen"` and `Cache-Control: no-store`.
- Reads are not audited. If a review needs to know who read what, the log stream is the only record, and it is not kept like the audit log.

## Alternatives considered

### Name `workspace_id` only when a credential reaches several workspaces

Kelpie does this. Under ADR-0015 a key almost always reaches several workspaces, so the exception would rarely apply. When it did, the tool list would change shape as a person's memberships change, and that breaks clients that cached it.

### Stateful sessions

A session id would let the server keep the caller between requests. It needs session storage, and it would keep a revoked key or a removed membership alive until the session ends. Nothing Lumen offers needs a session.

### Accept the session cookie on `/mcp`

It would let a browser page call MCP with the person's session. That needs CSRF protection for no benefit, since agents hold keys.

## References

- [MCP transports: Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [RFC 6750 §3](https://www.rfc-editor.org/rfc/rfc6750#section-3)
- Plan §7.3, decisions 75 to 79
