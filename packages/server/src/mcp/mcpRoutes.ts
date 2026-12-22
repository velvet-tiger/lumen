import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import type { McpServer } from '@modelcontextprotocol/server'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import type { Actor, Caller } from '../actor.ts'
import type { Logger } from '../logger.ts'
import { credentialOf, refuseRateLimited, takeRequest } from '../rateLimit/rateLimitRefusal.ts'
import type { RateLimiting } from '../rateLimit/rateLimitRefusal.ts'
import { RECORD_REQUEST_MAX_BYTES } from '../routes/records.ts'
import { noStore } from '../routes/requestRules.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { protectedResourceMetadataUrlOf } from '../auth/oauthProviderPlugin.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import type { OAuthConnectionService } from '../services/oauthConnections.ts'
import type { WorkspaceService } from '../services/workspaces.ts'
import { mcpInsufficientScope, mcpUnauthenticated } from './challenge.ts'
import { apiKeyVerifier, authenticateMcpRequest, oauthGrantVerifier } from './mcpCredential.ts'
import type { BearerTokenVerifier } from './mcpCredential.ts'
import type { LumenGuide } from './lumenGuideText.ts'
import { checkMcpTools, createLumenMcpServer } from './mcpServer.ts'
import type { McpTool } from './mcpServer.ts'
import { createToolCallLog } from './toolCallLog.ts'
import type { ToolCallLog } from './toolCallLog.ts'

/**
 * The MCP endpoint: Streamable HTTP at `/mcp`, stateless (ADR-0016).
 *
 * Each POST is one exchange. It checks the Origin and the bearer token before
 * reading any of the body, then reads one JSON-RPC message, then builds a fresh
 * server whose tools act as that caller on the `mcp` surface. There are no
 * sessions, so GET (the server-to-client stream) and DELETE (ending a session)
 * answer 405.
 *
 * Each POST counts against its credential's request limit, before the body is
 * read. A `tools/call` naming a tool that is not read-only also counts against
 * the write limit, once the message is parsed and before any server is built
 * (VEL-549). A call naming an unknown tool counts as a read.
 */

export const MCP_PATH = '/mcp'

/**
 * The largest request body read. MCP write tools (VEL-545) carry a whole record,
 * so this matches the record routes' limit rather than being smaller.
 */
export const MCP_REQUEST_MAX_BYTES = RECORD_REQUEST_MAX_BYTES

/** How long one exchange may run. Long past any tool's normal time, so it only ends one that is stuck. */
export const MCP_REQUEST_TIMEOUT_MS = 30_000

/**
 * After an abandoned exchange, how long its tool gets to finish before the
 * server is closed under it. The tool has been told through its signal.
 */
export const MCP_CLOSE_GRACE_MS = 5_000

export interface McpRouteDependencies {
  readonly logger: Logger
  readonly apiKeys: Pick<ApiKeyService, 'authenticate'>
  /** Checks OAuth access tokens issued to MCP clients (VEL-550). */
  readonly oauthConnections: Pick<OAuthConnectionService, 'authenticate'>
  /** Resolves a workspace tool's `workspace_id`. */
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
  /** Checked at boot by `checkMcpTools`. */
  readonly tools: readonly McpTool[]
  /** Served as the resource `lumen://guide`. */
  readonly guide: LumenGuide
  /** Lumen's public origin. A browser page from anywhere else may not call MCP. */
  readonly publicOrigin: string
  /** `MCP_REQUEST_TIMEOUT_MS` in the app. Tests pass a short one. */
  readonly requestTimeoutMs: number
  /** Per-credential request limits (VEL-549). */
  readonly rateLimits: RateLimiting
}

type McpEnv = { Variables: { readonly mcpActor: Actor } }

/**
 * The Origin check and authentication, before the body is read. A stranger
 * cannot make Lumen buffer a large body, as on `/v1`, where the body limit
 * follows `requireCaller`.
 */
function requireMcpCaller(
  ownOrigin: string,
  verifiers: readonly BearerTokenVerifier[],
  resourceMetadataUrl: string,
  dependencies: { readonly rateLimits: RateLimiting; readonly logger: Logger },
) {
  return createMiddleware<McpEnv>(async (c, next) => {
    // The transport spec asks servers to check Origin against DNS rebinding.
    // Agents and command-line clients send none, so a missing Origin passes.
    const origin = c.req.header('origin')

    if (origin !== undefined && origin !== ownOrigin) {
      return c.json({ error: 'forbidden_origin' }, 403)
    }

    const authentication = await authenticateMcpRequest(c.req.header('authorization'), verifiers)

    if (authentication.kind !== 'authenticated') {
      return mcpUnauthenticated(c, authentication.kind, resourceMetadataUrl)
    }

    // Counted before the body is read, so a caller over its limit cannot make
    // Lumen buffer one. The tool is not known yet, so this request has no
    // tool call log line; the warning `refuseRateLimited` logs stands for it.
    const decision = takeRequest(dependencies.rateLimits.limiter, authentication.actor, false)

    if (decision.kind === 'refused') {
      return refuseRateLimited(c, decision, { actor: authentication.actor, surface: 'mcp' }, dependencies)
    }

    c.set('mcpActor', authentication.actor)
    await next()
  })
}

/** A JSON-RPC error answered before the SDK sees the message. The id is null: it may not have been read. */
function jsonRpcError(c: Context, code: number, message: string): Response {
  return c.json({ jsonrpc: '2.0', id: null, error: { code, message } }, 400)
}

const JSON_RPC_PARSE_ERROR = -32700
const JSON_RPC_INVALID_REQUEST = -32600

const toolCallRequestSchema = z.object({ method: z.literal('tools/call'), params: z.object({ name: z.unknown() }).partial().optional() })

/** The tool a `tools/call` message names, as sent, or null for any other message. */
function calledTool(message: unknown): string | null {
  const parsed = toolCallRequestSchema.safeParse(message)

  if (!parsed.success) {
    return null
  }

  const name = parsed.data.params?.name

  return typeof name === 'string' ? name : ''
}

type Settled = { readonly kind: 'answered'; readonly response: Response } | { readonly kind: 'timeout' } | { readonly kind: 'aborted' }

/**
 * Waits for the exchange, but no longer than `timeoutMs`, and not past the
 * client hanging up. The SDK can leave an exchange unanswered, for example
 * when a request is cancelled mid-call, and nothing else would ever end it.
 */
async function settleWithin(work: Promise<Response>, timeoutMs: number, signal: AbortSignal): Promise<Settled> {
  if (signal.aborted) {
    return { kind: 'aborted' }
  }

  let stopWaiting = (): void => undefined
  const stopped = new Promise<Settled>((resolve) => {
    const timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
    const onAbort = (): void => resolve({ kind: 'aborted' })

    signal.addEventListener('abort', onAbort, { once: true })
    stopWaiting = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  })

  try {
    return await Promise.race([work.then((response): Settled => ({ kind: 'answered', response })), stopped])
  } finally {
    stopWaiting()
  }
}

/**
 * Writes the call's log line when no tool wrote one. An answer other than 200
 * means the transport turned the request away, for example a wrong Accept
 * header or protocol version, or a call sent as a notification.
 */
function recordUnreachedCall(callLog: ToolCallLog, tool: string | null, knownTools: ReadonlySet<string>, settled: Settled): void {
  if (tool === null) {
    return
  }

  if (settled.kind !== 'answered') {
    callLog.abandon(tool, settled.kind)
  } else if (!callLog.recorded()) {
    callLog.record(tool, settled.response.status !== 200 ? 'rejected' : knownTools.has(tool) ? 'invalid_arguments' : 'unknown_tool', null)
  }
}

/** Closes the server once the abandoned exchange settles, or after the grace period, whichever is first. */
async function closeWhenSettled(server: McpServer, work: Promise<Response>, logger: Logger): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const grace = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, MCP_CLOSE_GRACE_MS)
  })

  // A failure here was logged where `work` started; this only waits for it.
  await Promise.race([work.then(() => undefined, () => undefined), grace])
  clearTimeout(timer)
  await server.close()
  logger.debug('mcp server closed after an abandoned exchange')
}

/**
 * Collects what the SDK reports during an exchange, then logs it once the
 * answer is known. A request the SDK refused with a 4xx is the client's
 * mistake, such as a protocol version this server does not speak, which
 * Claude Code sends first and then falls back from. That is a warning, not an
 * error. Anything else, or anything after the answer, is an error.
 */
function createSdkErrorLog(logger: Logger) {
  const pending: string[] = []
  let answeredStatus: number | null = null

  return {
    onError: (error: Error): void => {
      if (answeredStatus === null) {
        pending.push(safeErrorMessage(error))
      } else {
        logger.error('mcp server error', { error: safeErrorMessage(error) })
      }
    },
    flush: (status: number): void => {
      answeredStatus = status

      for (const message of pending.splice(0)) {
        if (status >= 400 && status < 500) {
          logger.warn('mcp request refused', { status, error: message })
        } else {
          logger.error('mcp server error', { status, error: message })
        }
      }
    },
  }
}

export function mcpRoutes(dependencies: McpRouteDependencies): Hono<McpEnv> {
  const tools = checkMcpTools(dependencies.tools)
  const knownTools = new Set(tools.map((tool) => tool.name))
  const writeTools = new Set(tools.filter((tool) => !tool.readOnly).map((tool) => tool.name))
  // An OAuth token is tried first: it is told apart by its prefix, so a key skips it at once.
  const verifiers = [oauthGrantVerifier(dependencies.oauthConnections), apiKeyVerifier(dependencies.apiKeys)]
  const resourceMetadataUrl = protectedResourceMetadataUrlOf(new URL(dependencies.publicOrigin))
  const { logger } = dependencies
  const routes = new Hono<McpEnv>()

  // Every answer holds the caller's own data or a refusal. None may be cached.
  routes.use(MCP_PATH, noStore)

  routes.post(
    MCP_PATH,
    requireMcpCaller(new URL(dependencies.publicOrigin).origin, verifiers, resourceMetadataUrl, dependencies),
    bodyLimit({ maxSize: MCP_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    async (c) => {
      let message: unknown

      try {
        message = JSON.parse(await c.req.text())
      } catch (error: unknown) {
        // Only a body that is not JSON is expected here.
        if (!(error instanceof SyntaxError)) {
          throw error
        }

        return jsonRpcError(c, JSON_RPC_PARSE_ERROR, 'Parse error')
      }

      // Protocol revision 2025-06-18 removed JSON-RPC batches. The SDK can also
      // leave a batch unanswered, such as a call sent with its own cancellation.
      if (Array.isArray(message)) {
        return jsonRpcError(c, JSON_RPC_INVALID_REQUEST, 'Batches are not supported')
      }

      const caller: Caller = { actor: c.get('mcpActor'), surface: 'mcp' }
      const callLog = createToolCallLog(logger, caller.actor)
      const tool = calledTool(message)

      // Before the server is built, so a refused write leaves nothing to close.
      if (tool !== null && writeTools.has(tool)) {
        // A client the person allowed to read only may not write, whatever its role (ADR-0019).
        if (caller.actor.kind === 'oauth_grant' && caller.actor.grant.access !== 'write') {
          callLog.record(tool, 'rejected', null)
          return mcpInsufficientScope(c, resourceMetadataUrl)
        }

        const decision = dependencies.rateLimits.limiter.take(credentialOf(caller.actor), 'write')

        if (decision.kind === 'refused') {
          callLog.record(tool, 'rate_limited', null)
          return refuseRateLimited(c, decision, caller, dependencies)
        }
      }

      const abandoned = new AbortController()
      const sdkErrors = createSdkErrorLog(logger)
      const server = createLumenMcpServer(tools, dependencies.guide, { caller, workspaces: dependencies.workspaces, callLog, signal: abandoned.signal }, sdkErrors.onError)
      // JSON answers rather than an SSE stream: every tool answers once, and a
      // stateless server has nothing to stream later.
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: MCP_REQUEST_MAX_BYTES,
      })

      // The server is closed here unless an abandoned exchange hands it to
      // `closeWhenSettled`, so a throw anywhere below still closes it.
      let closeHandedOff = false

      try {
        await server.connect(transport)

        const work = transport.handleRequest(c.req.raw, { parsedBody: message })
        // If the deadline wins, the exchange may still fail later. Log it rather than leave it unhandled.
        work.catch((error: unknown) => logger.warn('mcp exchange failed after it was abandoned', { error: safeErrorMessage(error) }))

        const settled = await settleWithin(work, dependencies.requestTimeoutMs, c.req.raw.signal)
        recordUnreachedCall(callLog, tool, knownTools, settled)

        if (settled.kind === 'answered') {
          sdkErrors.flush(settled.response.status)
          return settled.response
        }

        // The client gets its answer now. The tool may still be working, and a
        // write may still commit: the signal tells it to stop, and the server
        // stays open until it settles or the grace period ends.
        abandoned.abort()
        sdkErrors.flush(settled.kind === 'timeout' ? 504 : 499)
        closeHandedOff = true
        closeWhenSettled(server, work, logger).catch((error: unknown) => logger.error('mcp server failed to close', { error: safeErrorMessage(error) }))

        if (settled.kind === 'timeout') {
          return c.json({ error: 'timeout' }, 504)
        }

        // The client has gone, so nobody reads this. 499 is the usual code for it.
        return new Response(JSON.stringify({ error: 'client_closed_request' }), { status: 499, headers: { 'content-type': 'application/json' } })
      } finally {
        if (!closeHandedOff) {
          await server.close()
        }
      }
    },
  )

  routes.all(MCP_PATH, (c) => {
    c.header('Allow', 'POST')
    return c.json({ error: 'method_not_allowed' }, 405)
  })

  return routes
}
