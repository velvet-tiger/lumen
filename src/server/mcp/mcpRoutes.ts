import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'

import type { Caller } from '../actor.ts'
import type { Logger } from '../logger.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import { mcpUnauthenticated } from './challenge.ts'
import { apiKeyVerifier, authenticateMcpRequest } from './mcpCredential.ts'
import { checkMcpTools, createLumenMcpServer } from './mcpServer.ts'
import type { McpTool } from './mcpServer.ts'

/**
 * The MCP endpoint: Streamable HTTP at `/mcp`, stateless (ADR-0016).
 *
 * Each POST is one exchange. It checks the Origin, authenticates the bearer
 * token, then builds a fresh server whose tools act as that caller on the
 * `mcp` surface. There are no sessions, so GET (the server-to-client stream)
 * and DELETE (ending a session) answer 405.
 */

export const MCP_PATH = '/mcp'

export interface McpRouteDependencies {
  readonly logger: Logger
  readonly apiKeys: Pick<ApiKeyService, 'authenticate'>
  /** Checked at boot by `checkMcpTools`. */
  readonly tools: readonly McpTool[]
  /** Lumen's public origin. A browser page from anywhere else may not call MCP. */
  readonly publicOrigin: string
}

export function mcpRoutes(dependencies: McpRouteDependencies): Hono {
  const tools = checkMcpTools(dependencies.tools)
  const ownOrigin = new URL(dependencies.publicOrigin).origin
  const verifiers = [apiKeyVerifier(dependencies.apiKeys)]
  const routes = new Hono()

  routes.post(MCP_PATH, async (c) => {
    // The transport spec asks servers to check Origin against DNS rebinding.
    // Agents and command-line clients send none, so a missing Origin passes.
    const origin = c.req.header('origin')

    if (origin !== undefined && origin !== ownOrigin) {
      c.header('Cache-Control', 'no-store')
      return c.json({ error: 'forbidden_origin' }, 403)
    }

    const authentication = await authenticateMcpRequest(c.req.header('authorization'), verifiers)

    if (authentication.kind !== 'authenticated') {
      return mcpUnauthenticated(c, authentication.kind)
    }

    const caller: Caller = { actor: authentication.actor, surface: 'mcp' }
    const server = createLumenMcpServer(caller, tools, dependencies.logger)
    // JSON answers rather than an SSE stream: every tool answers once, and a
    // stateless server has nothing to stream later.
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })

    await server.connect(transport)

    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await server.close()
    }
  })

  routes.all(MCP_PATH, (c) => {
    c.header('Allow', 'POST')
    return c.json({ error: 'method_not_allowed' }, 405)
  })

  return routes
}
