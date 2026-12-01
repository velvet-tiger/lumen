import type { LinkService } from '../../services/links.ts'
import type { RecordService } from '../../services/records.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { provenanceArguments, recordIdArgument, refusalText, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'
import { writtenRecordAnswer } from './recordGet.ts'
import { expectedRevisionArgument } from './recordUpdate.ts'
import { staleText } from './staleAnswer.ts'

/**
 * `record_archive`: archives a record through the record service's
 * `archive` (VEL-545). There is no hard delete over MCP, and no restore: a
 * person restores a record in Lumen. It names the revision it was based on,
 * and needs a change summary and sources, like every write.
 */

const RECORD_ARCHIVE_TOOL = 'record_archive'

export function recordArchiveTool(records: Pick<RecordService, 'archive' | 'ownerNames'>, links: Pick<LinkService, 'listForRecord'>): McpTool {
  return defineMcpTool({
    name: RECORD_ARCHIVE_TOOL,
    scope: 'workspace',
    title: 'Archive a record',
    description:
      'Archives a record: it leaves lists and can no longer be changed, but keeps its history and links, and a person can restore it in Lumen. Nothing is ever deleted over MCP. Read it with record_get first, and pass its revision as expected_revision. A record changed since is refused as stale, with the record as it is now. Needs change_summary, saying why, and sources: the real URLs, file paths or ticket ids behind the decision. Never invent a source. Answers with the archived record as record_get shows it. If its links cannot be read just after, links is null and links_unavailable is true; the write still stands.',
    inputShape: {
      record_id: recordIdArgument.describe('The record’s id, from records_list or a link.'),
      expected_revision: expectedRevisionArgument,
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace, signal }, args) => {
      const archived = await records.archive(
        caller,
        workspace.slug,
        args.record_id,
        { expectedRevision: args.expected_revision, summary: args.change_summary, sources: args.sources },
        { signal },
      )

      if (archived.kind === 'refused') {
        return { kind: 'refused', message: refusalText(archived.refusal, archived.issues, WRITE_ARGUMENT_NAMES) }
      }

      if (archived.kind === 'stale') {
        return staleText({ records, links }, caller, workspace.slug, archived.current)
      }

      return { kind: 'ok', value: await writtenRecordAnswer({ records, links }, caller, workspace.slug, archived.value) }
    },
  })
}
