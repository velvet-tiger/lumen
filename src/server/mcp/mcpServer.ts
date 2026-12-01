import { McpServer } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { WORKSPACE_ID_ARGUMENT, workspaceIdSchema } from './workspaceArgument.ts'

/**
 * Lumen's MCP tools, and the server that offers them to one request.
 *
 * A tool is a thin adapter: it checks its arguments, calls a service with the
 * request's `Caller`, and shapes the answer. Behaviour lives in the services,
 * which REST and the UI share, so MCP has none of its own.
 *
 * The server is stateless (ADR-0016). Each request gets a fresh `McpServer`
 * whose tools close over that request's caller, so nothing about a caller
 * outlives its request.
 */

export const MCP_SERVER_INFO = { name: 'lumen', version: '0.0.0' } as const

export const MCP_INSTRUCTIONS =
  'Lumen holds what the company knows about itself. Every workspace-scoped tool takes a workspace_id. Call workspaces_list first to see the workspaces this credential reaches.'

/** What a tool's `run` gets besides its arguments. */
export interface McpToolContext {
  /** Always on the `mcp` surface, so writes record where they came from. */
  readonly caller: Caller
}

/**
 * A tool's answer. `refused` is an answer the agent can act on, such as an
 * unknown workspace, sent as a tool error. `workspaceId` is for the log line.
 */
export type McpToolOutcome<Output> =
  | { readonly kind: 'ok'; readonly value: Output; readonly workspaceId?: string }
  | { readonly kind: 'refused'; readonly message: string; readonly workspaceId?: string }

export interface McpToolSpec<Input extends z.ZodRawShape, Output extends z.ZodRawShape> {
  readonly name: string
  readonly title: string
  readonly description: string
  /** Spread `workspaceArgumentShape` in for a workspace-scoped tool. Never declare `workspace_id` any other way. */
  readonly inputShape: Input
  readonly outputShape: Output
  /** True for a tool that changes nothing. Sent to clients as `readOnlyHint`. */
  readonly readOnly: boolean
  readonly run: (context: McpToolContext, args: z.output<z.ZodObject<Input>>) => Promise<McpToolOutcome<z.output<z.ZodObject<Output>>>>
}

/** A tool with its types sealed in, so tools of different shapes fit in one list. */
export interface McpTool {
  readonly name: string
  readonly inputShape: z.ZodRawShape
  readonly register: (server: McpServer, caller: Caller, logger: Logger) => void
}

export function defineMcpTool<Input extends z.ZodRawShape, Output extends z.ZodRawShape>(spec: McpToolSpec<Input, Output>): McpTool {
  return {
    name: spec.name,
    inputShape: spec.inputShape,
    register: (server, caller, logger) => {
      server.registerTool(
        spec.name,
        {
          title: spec.title,
          description: spec.description,
          inputSchema: z.object(spec.inputShape).strict(),
          outputSchema: z.object(spec.outputShape),
          annotations: { readOnlyHint: spec.readOnly },
        },
        (args) => runTool(spec, { caller }, args, logger),
      )
    },
  }
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

async function runTool<Input extends z.ZodRawShape, Output extends z.ZodRawShape>(
  spec: McpToolSpec<Input, Output>,
  context: McpToolContext,
  args: z.output<z.ZodObject<Input>>,
  logger: Logger,
): Promise<CallToolResult> {
  const { actor } = context.caller
  // Ids only. Never an email address, and never the arguments.
  const who = {
    tool: spec.name,
    actor_kind: actor.kind,
    account_id: actor.kind === 'account' ? actor.account.id : actor.key.accountId,
    key_id: actor.kind === 'api_key' ? actor.key.keyId : null,
  }

  let outcome: McpToolOutcome<z.output<z.ZodObject<Output>>>

  try {
    outcome = await spec.run(context, args)
  } catch (error: unknown) {
    // The request's last stop, like `app.onError`. The SDK would put the raw
    // message in the tool result, and a failed query's message holds its
    // parameters. So log a safe message and tell the agent nothing more.
    logger.error('mcp tool call', { ...who, workspace_id: null, outcome: 'error', error: safeErrorMessage(error) })
    return toolError('internal_error')
  }

  logger.info('mcp tool call', { ...who, workspace_id: outcome.workspaceId ?? null, outcome: outcome.kind })

  if (outcome.kind === 'refused') {
    return toolError(outcome.message)
  }

  return { content: [{ type: 'text', text: JSON.stringify(outcome.value) }], structuredContent: outcome.value }
}

/**
 * Checks the tool list once, at boot. Refuses two tools with one name, and a
 * tool that declares `workspace_id` other than through `workspaceArgumentShape`,
 * so every workspace-scoped tool describes and checks it the same way.
 */
export function checkMcpTools(tools: readonly McpTool[]): readonly McpTool[] {
  const names = new Set<string>()

  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`MCP tool "${tool.name}" is registered twice`)
    }

    names.add(tool.name)

    const workspaceId = tool.inputShape[WORKSPACE_ID_ARGUMENT]

    if (workspaceId !== undefined && workspaceId !== workspaceIdSchema) {
      throw new Error(`MCP tool "${tool.name}" declares ${WORKSPACE_ID_ARGUMENT} itself. Spread workspaceArgumentShape into its input instead.`)
    }
  }

  return tools
}

/** A fresh server for one request, offering `tools` as `caller`. */
export function createLumenMcpServer(caller: Caller, tools: readonly McpTool[], logger: Logger): McpServer {
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS })

  for (const tool of tools) {
    tool.register(server, caller, logger)
  }

  return server
}
