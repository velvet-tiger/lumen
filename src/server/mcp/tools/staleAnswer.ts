import type { Caller } from '../../actor.ts'
import type { RecordView } from '../../services/records.ts'
import type { McpToolOutcome } from '../mcpServer.ts'
import { recordAnswer } from './recordGet.ts'
import type { RecordAnswerServices } from './recordGet.ts'

/**
 * The refusal for a change based on an old revision (plan §9.1). It says the
 * change was not saved, and holds the record as it is now, in record_get's
 * shape, so the agent can redo its change on that version without another
 * call. REST answers the same case 409 `stale` with the current record.
 *
 * Nothing was written, so this is a read like record_get: when the caller
 * can no longer read the record's links, such as a membership lost in
 * between, it says stale and gives the current revision, with no content.
 */
export async function staleText<Output>(services: RecordAnswerServices, caller: Caller, workspaceSlug: string, current: RecordView): Promise<McpToolOutcome<Output>> {
  const head = `stale: The record has changed since the revision you based this on, so nothing was saved. It is at revision ${current.revision} now.`
  const answer = await recordAnswer(services, caller, workspaceSlug, current)

  if (answer.kind === 'refused') {
    return { kind: 'refused', message: `${head} This credential cannot read it now.` }
  }

  return {
    kind: 'refused',
    message: `${head} Redo your change on this version, with expected_revision ${current.revision}. Current record: ${JSON.stringify(answer.value)}`,
  }
}
