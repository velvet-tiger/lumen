import type { Actor } from '../actor.ts'
import { accountIdOf, actorId } from '../actor.ts'
import type { Logger } from '../logger.ts'

/**
 * One log line for each `tools/call` request (ADR-0016), with ids only: never
 * an email address, never the arguments.
 *
 * The tool wrapper writes the line when the call reaches a tool. A call the SDK
 * refuses first, such as one naming an unknown tool or with arguments that fail
 * the tool's schema, never reaches the wrapper, so the route writes the line
 * for it afterwards. `record` writes once, so the two can never both write.
 */

export type ToolCallOutcome = 'ok' | 'refused' | 'invalid_arguments' | 'unknown_tool' | 'error' | 'timeout' | 'aborted'

/** A tool name comes from the request, so the log keeps at most this many characters of it. */
export const MAX_LOGGED_TOOL_NAME_LENGTH = 100

export interface ToolCallLog {
  /** Writes the line, unless one was already written for this request. */
  readonly record: (tool: string, outcome: ToolCallOutcome, workspaceId: string | null, error?: string) => void
  readonly recorded: () => boolean
}

export function createToolCallLog(logger: Logger, actor: Actor): ToolCallLog {
  let written = false

  return {
    record: (tool, outcome, workspaceId, error) => {
      if (written) {
        return
      }

      written = true
      const fields = {
        tool: tool.slice(0, MAX_LOGGED_TOOL_NAME_LENGTH),
        actor_kind: actor.kind,
        account_id: accountIdOf(actor),
        key_id: actor.kind === 'api_key' ? actorId(actor) : null,
        workspace_id: workspaceId,
        outcome,
      }

      if (error === undefined) {
        logger.info('mcp tool call', fields)
      } else {
        logger.error('mcp tool call', { ...fields, error })
      }
    },
    recorded: () => written,
  }
}
