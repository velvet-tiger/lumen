import type { Caller } from '../../actor.ts'
import type { RecordView } from '../../services/records.ts'
import type { McpToolOutcome } from '../mcpServer.ts'
import { recordAnswer } from './recordGet.ts'
import type { RecordAnswer, RecordAnswerServices } from './recordGet.ts'

/**
 * The refusal for a change based on an old revision (plan §9.1). It says the
 * change was not saved, and holds the record as it is now, in record_get's
 * shape, so the agent can redo its change on that version without another
 * call. REST answers the same case 409 `stale` with the current record.
 */
export async function staleText(services: RecordAnswerServices, caller: Caller, workspaceSlug: string, current: RecordView): Promise<McpToolOutcome<RecordAnswer>> {
  const answer = await recordAnswer(services, caller, workspaceSlug, current)

  if (answer.kind === 'refused') {
    return answer
  }

  return {
    kind: 'refused',
    message: `stale: The record has changed since the revision you based this on, so nothing was saved. It is at revision ${current.revision} now. Redo your change on this version, with expected_revision ${current.revision}. Current record: ${JSON.stringify(answer.value)}`,
  }
}
