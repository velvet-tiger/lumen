import type { Actor } from '../actor.ts'
import { accountIdOf, actorId } from '../actor.ts'
import type { Logger } from '../logger.ts'

/**
 * The log line for each `tools/call` request (ADR-0016), with ids only: never
 * an email address, never the arguments.
 *
 * The tool wrapper writes the line when the call reaches a tool. A call refused
 * before any tool ran gets its line from the route afterwards. `record` writes
 * once, so the two never both write.
 *
 * One exception gives a call a second line. When the exchange is abandoned,
 * past its deadline or because the client hung up, the route writes `timeout`
 * or `aborted` at once. The tool may still finish later, and what it did then
 * matters, since a write may have committed. So its real outcome is written as
 * a second line, prefixed `late_`.
 */

/** `rate_limited`: the call was a write over its credential's write limit, so it never reached the server (VEL-549). */
export type ToolCallOutcome = 'ok' | 'refused' | 'invalid_arguments' | 'unknown_tool' | 'rejected' | 'rate_limited' | 'error'

export type AbandonedOutcome = 'timeout' | 'aborted'

/** The outcome a tool reached after its exchange was abandoned. */
export type LateOutcome = `late_${'ok' | 'refused' | 'error'}`

/** A tool name comes from the request, so the log keeps at most this many characters of it. */
export const MAX_LOGGED_TOOL_NAME_LENGTH = 100

export interface ToolCallLog {
  /** Writes the line, unless one was already written. After `abandon`, writes the late line instead. */
  readonly record: (tool: string, outcome: ToolCallOutcome, workspaceId: string | null, error?: string) => void
  /** Writes `timeout` or `aborted` for a call that has no line yet, and marks the exchange abandoned. */
  readonly abandon: (tool: string, outcome: AbandonedOutcome) => void
  readonly recorded: () => boolean
}

function lateOutcomeOf(outcome: ToolCallOutcome): LateOutcome | null {
  switch (outcome) {
    case 'ok':
      return 'late_ok'
    case 'refused':
      return 'late_refused'
    case 'error':
      return 'late_error'
    default:
      // Only a tool reports after an abandon, and a tool ends in one of the three above.
      return null
  }
}

export function createToolCallLog(logger: Logger, actor: Actor): ToolCallLog {
  let state: 'open' | 'written' | 'abandoned' | 'closed' = 'open'

  const write = (tool: string, outcome: ToolCallOutcome | AbandonedOutcome | LateOutcome, workspaceId: string | null, error?: string): void => {
    const fields = {
      tool: tool.slice(0, MAX_LOGGED_TOOL_NAME_LENGTH),
      actor_kind: actor.kind,
      account_id: accountIdOf(actor),
      key_id: actor.kind === 'api_key' ? actorId(actor) : null,
      connection_id: actor.kind === 'oauth_grant' ? actorId(actor) : null,
      workspace_id: workspaceId,
      outcome,
    }

    if (error === undefined) {
      logger.info('mcp tool call', fields)
    } else {
      logger.error('mcp tool call', { ...fields, error })
    }
  }

  return {
    record: (tool, outcome, workspaceId, error) => {
      if (state === 'open') {
        state = 'written'
        write(tool, outcome, workspaceId, error)
        return
      }

      const late = lateOutcomeOf(outcome)

      if (state === 'abandoned' && late !== null) {
        state = 'closed'
        write(tool, late, workspaceId, error)
      }
    },
    abandon: (tool, outcome) => {
      if (state === 'open') {
        state = 'abandoned'
        write(tool, outcome, null)
      }
    },
    recorded: () => state !== 'open',
  }
}
