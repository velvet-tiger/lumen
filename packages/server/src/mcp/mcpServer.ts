import { McpServer } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { WorkspaceService, WorkspaceView } from '../services/workspaces.ts'
import { LUMEN_GUIDE_URI } from './lumenGuideText.ts'
import type { LumenGuide } from './lumenGuideText.ts'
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
 * A tool answers with compact JSON as text, and nothing else: no
 * `structuredContent` and no `outputSchema`. Agents pay for every token, and
 * the same answer twice would double the cost (decision 83).
 *
 * The server is stateless. Each request gets a fresh `McpServer` whose tools
 * close over that request's caller, so nothing about a caller outlives its
 * request.
 */

export const MCP_SERVER_INFO = { name: 'lumen', version: '0.1.0' } as const

const MCP_INSTRUCTIONS =
  'Lumen holds what the company knows about itself. Every workspace-scoped tool takes a workspace_id. Call workspaces_list first to see the workspaces this credential reaches.'

/** What a global tool's `run` gets besides its arguments. */
export interface McpToolContext {
  /** Always on the `mcp` surface, so writes record where they came from. */
  readonly caller: Caller
  /**
   * Aborts when the exchange runs past its deadline or the client hangs up.
   * The client has then been answered already, with 504 or nothing, and will
   * not see this tool's result. A write tool must check it before it commits,
   * and commit nothing once it has aborted (ADR-0016). It cannot undo a commit
   * that already happened, so `record_create` also takes an idempotency key
   * (ADR-0018).
   */
  readonly signal: AbortSignal
}

/** What a workspace tool's `run` gets: the workspace its `workspace_id` named, already checked. */
export interface McpWorkspaceToolContext extends McpToolContext {
  readonly workspace: WorkspaceView
}

/** A tool's answer. `refused` is an answer the agent can act on, sent as a tool error. */
export type McpToolOutcome<Output> = { readonly kind: 'ok'; readonly value: Output } | { readonly kind: 'refused'; readonly message: string }

interface McpToolSpecBase<Input extends z.ZodRawShape> {
  readonly name: string
  readonly title: string
  readonly description: string
  /** The tool's own arguments. Never `workspace_id`: a workspace tool gets that from its scope. */
  readonly inputShape: Input
  /** True for a tool that changes nothing. Sent to clients as `readOnlyHint`. */
  readonly readOnly: boolean
}

/** The schema a global tool advertises, and what it hands `run`. */
type GlobalInput<Input extends z.ZodRawShape> = z.ZodObject<Input, z.core.$strict>
type WorkspaceArgumentShape = typeof workspaceArgumentShape
/** The schema a workspace tool advertises: its own arguments and `workspace_id`. */
type WorkspaceInput<Input extends z.ZodRawShape> = z.ZodObject<WorkspaceArgumentShape & Input, z.core.$strict>

/** What a tool answers with. It is sent as JSON, so it holds JSON values only: no dates, no `undefined` it relies on. */
type ToolResult<Output> = Promise<McpToolOutcome<Output>>

export interface GlobalMcpToolSpec<Input extends z.ZodRawShape, Output> extends McpToolSpecBase<Input> {
  readonly scope: 'global'
  /** `args` are the SDK's parse of the advertised schema, so transforms have run. */
  readonly run: (context: McpToolContext, args: z.output<GlobalInput<Input>>) => ToolResult<Output>
}

export interface WorkspaceMcpToolSpec<Input extends z.ZodRawShape, Output> extends McpToolSpecBase<Input> {
  readonly scope: 'workspace'
  /**
   * `args` are the SDK's parse of the advertised schema, so transforms have
   * run. They still hold `workspace_id` as sent; use `context.workspace`,
   * which is the checked one.
   */
  readonly run: (context: McpWorkspaceToolContext, args: z.output<WorkspaceInput<Input>>) => ToolResult<Output>
}

export type McpToolSpec<Input extends z.ZodRawShape, Output> = GlobalMcpToolSpec<Input, Output> | WorkspaceMcpToolSpec<Input, Output>

/** Everything one request's tools share. */
export interface McpRequestContext {
  readonly caller: Caller
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
  readonly callLog: ToolCallLog
  /** Given to each tool as `McpToolContext.signal`. */
  readonly signal: AbortSignal
}

/** A tool with its types sealed in, so tools of different shapes fit in one list. */
export interface McpTool {
  readonly name: string
  /** The tool's own input shape, before any `workspace_id` its scope adds. */
  readonly declaredShape: z.ZodRawShape
  /** From the spec. A call to a tool that is not read-only counts against the write limit (VEL-549). */
  readonly readOnly: boolean
  readonly register: (server: McpServer, context: McpRequestContext) => void
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/**
 * Runs `work`, logs its outcome, and turns it into a tool result. The tool
 * call's one log line is written here when the call reaches a tool.
 */
async function settleTool<Output>(
  name: string,
  context: McpRequestContext,
  work: (setWorkspace: (workspace: WorkspaceView) => void) => ToolResult<Output>,
): Promise<CallToolResult> {
  let workspaceId: string | null = null
  let outcome: McpToolOutcome<Output>
  let text: string

  try {
    outcome = await work((workspace) => {
      workspaceId = workspace.id
    })
    // Here, so a value JSON cannot hold is logged and answered as any other failure.
    text = outcome.kind === 'refused' ? outcome.message : JSON.stringify(outcome.value)
  } catch (error: unknown) {
    // The request's last stop, like `app.onError`. The SDK would put the raw
    // message in the tool result, and a failed query's message holds its
    // parameters. So log a safe message and tell the agent nothing more.
    context.callLog.record(name, 'error', workspaceId, safeErrorMessage(error))
    return toolError('internal_error')
  }

  context.callLog.record(name, outcome.kind, workspaceId)

  return outcome.kind === 'refused' ? toolError(text) : { content: [{ type: 'text', text }] }
}

/**
 * Runs `work` in the workspace the call named, or refuses an id the caller
 * cannot use. Every workspace tool goes through here, an extension's too.
 */
export function settleWorkspaceTool<Output>(
  name: string,
  context: McpRequestContext,
  workspaceId: string,
  work: (toolContext: McpWorkspaceToolContext) => ToolResult<Output>,
): Promise<CallToolResult> {
  return settleTool(name, context, async (setWorkspace) => {
    const resolution = await resolveWorkspaceArgument(context.workspaces, context.caller.actor, workspaceId)

    if (resolution.kind === 'refused') {
      return { kind: 'refused', message: resolution.message }
    }

    setWorkspace(resolution.workspace)
    return work({ caller: context.caller, signal: context.signal, workspace: resolution.workspace })
  })
}

function registerGlobalTool<Input extends z.ZodRawShape, Output>(
  spec: GlobalMcpToolSpec<Input, Output>,
  server: McpServer,
  context: McpRequestContext,
): void {
  const advertised: GlobalInput<Input> = z.object(spec.inputShape).strict()

  server.registerTool(
    spec.name,
    { title: spec.title, description: spec.description, inputSchema: advertised, annotations: { readOnlyHint: spec.readOnly } },
    // The SDK has parsed `args` with `advertised`. They pass through unchanged,
    // so a transform in the schema runs once.
    (args) => settleTool(spec.name, context, () => spec.run({ caller: context.caller, signal: context.signal }, args)),
  )
}

/** Reads `workspace_id` alone. A plain z.object ignores the tool's other arguments. */
const workspaceArgumentSchema = z.object(workspaceArgumentShape)

function registerWorkspaceTool<Input extends z.ZodRawShape, Output>(
  spec: WorkspaceMcpToolSpec<Input, Output>,
  server: McpServer,
  context: McpRequestContext,
): void {
  const advertised: WorkspaceInput<Input> = z.object({ ...workspaceArgumentShape, ...spec.inputShape }).strict()

  server.registerTool(
    spec.name,
    { title: spec.title, description: spec.description, inputSchema: advertised, annotations: { readOnlyHint: spec.readOnly } },
    (args) => {
      // The SDK has parsed `args` with `advertised`, and they pass through
      // unchanged, so a transform runs once. TypeScript cannot take a key
      // off this generic object's type, so the id is read with a schema of
      // its own: a plain string, so reading it again changes nothing.
      const { workspace_id: workspaceId } = workspaceArgumentSchema.parse(args)

      return settleWorkspaceTool(spec.name, context, workspaceId, (toolContext) => spec.run(toolContext, args))
    },
  )
}

export function defineMcpTool<Input extends z.ZodRawShape, Output>(spec: McpToolSpec<Input, Output>): McpTool {
  return {
    name: spec.name,
    declaredShape: spec.inputShape,
    readOnly: spec.readOnly,
    register: (server, context) => {
      if (spec.scope === 'workspace') {
        registerWorkspaceTool(spec, server, context)
      } else {
        registerGlobalTool(spec, server, context)
      }
    },
  }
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

/**
 * A fresh server for one request, offering `tools` as the context's caller.
 * `onError` gets failures the SDK reports, such as a request it refuses; the
 * route decides how loudly to log them.
 */
export function createLumenMcpServer(tools: readonly McpTool[], guide: LumenGuide, context: McpRequestContext, onError: (error: Error) => void): McpServer {
  // `listChanged` is off: the tool list is fixed at boot, and a stateless
  // server has no stream to announce a change on.
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS, capabilities: { tools: { listChanged: false } } })

  server.server.onerror = onError

  // The guide reads the same for every caller, so the resource needs no context (VEL-564).
  server.registerResource(
    'lumen_guide',
    LUMEN_GUIDE_URI,
    { title: 'How to use Lumen', description: guide.resourceDescription, mimeType: 'text/markdown' },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guide.markdown }] }),
  )

  for (const tool of tools) {
    tool.register(server, context)
  }

  return server
}
