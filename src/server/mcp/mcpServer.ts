import { McpServer } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { Logger } from '../logger.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { WorkspaceService, WorkspaceView } from '../services/workspaces.ts'
import type { ToolCallLog } from './toolCallLog.ts'
import { WORKSPACE_ID_ARGUMENT, resolveWorkspaceArgument, workspaceArgumentShape } from './workspaceArgument.ts'

/**
 * Lumen's MCP tools, and the server that offers them to one request.
 *
 * A tool is a thin adapter: it checks its arguments, calls a service with the
 * request's `Caller`, and shapes the answer. Behaviour lives in the services,
 * which REST and the UI share, so MCP has none of its own.
 *
 * A tool's scope says whether it acts in one workspace. A `workspace` tool gets
 * `workspace_id` from here, never from its own input: the wrapper adds it to the
 * advertised schema, resolves it against what the caller reaches, and gives the
 * tool the workspace. So every workspace tool asks for it, checks it and refuses
 * it the same way (ADR-0016).
 *
 * The server is stateless. Each request gets a fresh `McpServer` whose tools
 * close over that request's caller, so nothing about a caller outlives its
 * request.
 */

const MCP_SERVER_INFO = { name: 'lumen', version: '0.0.0' } as const

const MCP_INSTRUCTIONS =
  'Lumen holds what the company knows about itself. Every workspace-scoped tool takes a workspace_id. Call workspaces_list first to see the workspaces this credential reaches.'

/** What a global tool's `run` gets besides its arguments. */
export interface McpToolContext {
  /** Always on the `mcp` surface, so writes record where they came from. */
  readonly caller: Caller
}

/** What a workspace tool's `run` gets: the workspace its `workspace_id` named, already checked. */
export interface McpWorkspaceToolContext extends McpToolContext {
  readonly workspace: WorkspaceView
}

/** A tool's answer. `refused` is an answer the agent can act on, sent as a tool error. */
export type McpToolOutcome<Output> = { readonly kind: 'ok'; readonly value: Output } | { readonly kind: 'refused'; readonly message: string }

interface McpToolSpecBase<Input extends z.ZodRawShape, Output extends z.ZodRawShape> {
  readonly name: string
  readonly title: string
  readonly description: string
  /** The tool's own arguments. Never `workspace_id`: a workspace tool gets that from its scope. */
  readonly inputShape: Input
  readonly outputShape: Output
  /** True for a tool that changes nothing. Sent to clients as `readOnlyHint`. */
  readonly readOnly: boolean
}

type ToolRun<Context, Input extends z.ZodRawShape, Output extends z.ZodRawShape> = (
  context: Context,
  args: z.output<z.ZodObject<Input>>,
) => Promise<McpToolOutcome<z.output<z.ZodObject<Output>>>>

export interface GlobalMcpToolSpec<Input extends z.ZodRawShape, Output extends z.ZodRawShape> extends McpToolSpecBase<Input, Output> {
  readonly scope: 'global'
  readonly run: ToolRun<McpToolContext, Input, Output>
}

export interface WorkspaceMcpToolSpec<Input extends z.ZodRawShape, Output extends z.ZodRawShape> extends McpToolSpecBase<Input, Output> {
  readonly scope: 'workspace'
  readonly run: ToolRun<McpWorkspaceToolContext, Input, Output>
}

export type McpToolSpec<Input extends z.ZodRawShape, Output extends z.ZodRawShape> = GlobalMcpToolSpec<Input, Output> | WorkspaceMcpToolSpec<Input, Output>

/** Everything one request's tools share. */
export interface McpRequestContext {
  readonly caller: Caller
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
  readonly callLog: ToolCallLog
}

/** A tool with its types sealed in, so tools of different shapes fit in one list. */
export interface McpTool {
  readonly name: string
  /** The tool's own input shape, before any `workspace_id` its scope adds. */
  readonly declaredShape: z.ZodRawShape
  readonly register: (server: McpServer, context: McpRequestContext) => void
}

export function defineMcpTool<Input extends z.ZodRawShape, Output extends z.ZodRawShape>(spec: McpToolSpec<Input, Output>): McpTool {
  const advertised = spec.scope === 'workspace' ? z.object({ ...workspaceArgumentShape, ...spec.inputShape }).strict() : z.object(spec.inputShape).strict()

  return {
    name: spec.name,
    declaredShape: spec.inputShape,
    register: (server, context) => {
      server.registerTool(
        spec.name,
        {
          title: spec.title,
          description: spec.description,
          inputSchema: advertised,
          outputSchema: z.object(spec.outputShape),
          annotations: { readOnlyHint: spec.readOnly },
        },
        // The SDK has already checked `args` against `advertised`. They are
        // parsed again in `runTool`, by schema, to get their types back.
        (args: unknown) => runTool(spec, context, args),
      )
    },
  }
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

const workspaceArgumentSchema = z.object(workspaceArgumentShape)

async function runTool<Input extends z.ZodRawShape, Output extends z.ZodRawShape>(
  spec: McpToolSpec<Input, Output>,
  context: McpRequestContext,
  args: unknown,
): Promise<CallToolResult> {
  const { caller, callLog } = context
  let workspace: WorkspaceView | null = null
  let outcome: McpToolOutcome<z.output<z.ZodObject<Output>>>

  try {
    // A plain z.object drops keys it does not name, so this leaves out `workspace_id`.
    const ownArgs = z.object(spec.inputShape).parse(args)

    if (spec.scope === 'workspace') {
      const resolution = await resolveWorkspaceArgument(context.workspaces, caller.actor, workspaceArgumentSchema.parse(args).workspace_id)

      if (resolution.kind === 'refused') {
        callLog.record(spec.name, 'refused', null)
        return toolError(resolution.message)
      }

      workspace = resolution.workspace
      outcome = await spec.run({ caller, workspace }, ownArgs)
    } else {
      outcome = await spec.run({ caller }, ownArgs)
    }
  } catch (error: unknown) {
    // The request's last stop, like `app.onError`. The SDK would put the raw
    // message in the tool result, and a failed query's message holds its
    // parameters. So log a safe message and tell the agent nothing more.
    callLog.record(spec.name, 'error', workspace?.id ?? null, safeErrorMessage(error))
    return toolError('internal_error')
  }

  callLog.record(spec.name, outcome.kind, workspace?.id ?? null)

  if (outcome.kind === 'refused') {
    return toolError(outcome.message)
  }

  return { content: [{ type: 'text', text: JSON.stringify(outcome.value) }], structuredContent: outcome.value }
}

/**
 * Checks the tool list once, at boot. Refuses two tools with one name, and a
 * tool that declares `workspace_id` in its own input, whatever its schema: a
 * workspace tool gets it from its scope.
 */
export function checkMcpTools(tools: readonly McpTool[]): readonly McpTool[] {
  const names = new Set<string>()

  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`MCP tool "${tool.name}" is registered twice`)
    }

    names.add(tool.name)

    if (Object.hasOwn(tool.declaredShape, WORKSPACE_ID_ARGUMENT)) {
      throw new Error(`MCP tool "${tool.name}" declares ${WORKSPACE_ID_ARGUMENT} itself. Give it scope 'workspace' instead.`)
    }
  }

  return tools
}

/** A fresh server for one request, offering `tools` as the context's caller. */
export function createLumenMcpServer(tools: readonly McpTool[], context: McpRequestContext, logger: Logger): McpServer {
  // `listChanged` is off: the tool list is fixed at boot, and a stateless
  // server has no stream to announce a change on.
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS, capabilities: { tools: { listChanged: false } } })

  // Failures inside the SDK, such as a message it cannot handle. Never the raw message.
  server.server.onerror = (error) => {
    logger.error('mcp server error', { error: safeErrorMessage(error) })
  }

  for (const tool of tools) {
    tool.register(server, context)
  }

  return server
}
