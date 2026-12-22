import { z } from 'zod'

import type { RecordService } from '../../services/records.ts'
import { REVISION_CURSOR_MAX_CHARACTERS, REVISION_PAGE_LIMIT_MAX } from '../../services/revisionHistory.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { refusalText } from './recordAnswers.ts'

/**
 * `record_history`: a record's revisions, newest first, through the record
 * service's `listRevisions` (ADR-0013). Each row says who made it, from
 * where, why and from what. A viewer does not see revisions made while a
 * record was a draft, and `hidden_count` says how many there are.
 */

const RECORD_HISTORY_TOOL = 'record_history'

/** Smaller than the REST default, for the same reason as `records_list`. */
const RECORD_HISTORY_LIMIT_DEFAULT = 20

export function recordHistoryTool(records: Pick<RecordService, 'listRevisions'>): McpTool {
  return defineMcpTool({
    name: RECORD_HISTORY_TOOL,
    scope: 'workspace',
    title: 'Get a record’s history',
    description:
      'Lists a record’s revisions, newest first: the revision number, when, the actor (kind and name), the surface it came from (ui, api, mcp, cli), the change summary, the sources it was based on, and reverted_from for a revert. redacted_at is set when a platform admin removed that revision’s content: its title, body, fields, summary and sources then read as placeholders. hidden_count says how many revisions this credential may not see. Pass next_cursor back as cursor for older ones. Next: record_get for the record as it is now.',
    inputShape: {
      record_id: z.string().min(1).max(200).describe('The record’s id, from records_list or a link.'),
      cursor: z.string().min(1).max(REVISION_CURSOR_MAX_CHARACTERS).optional().describe('next_cursor from the previous page.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(REVISION_PAGE_LIMIT_MAX)
        .optional()
        .describe(`Revisions per page, 1 to ${REVISION_PAGE_LIMIT_MAX}. Left out: ${RECORD_HISTORY_LIMIT_DEFAULT}.`),
    },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const page = await records.listRevisions(caller, workspace.slug, args.record_id, {
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        limit: args.limit ?? RECORD_HISTORY_LIMIT_DEFAULT,
      })

      if (page.kind === 'refused') {
        return { kind: 'refused', message: refusalText(page.refusal, page.issues) }
      }

      return {
        kind: 'ok',
        value: {
          revisions: page.value.revisions.map((revision) => ({
            revision: revision.revision,
            at: revision.createdAt.toISOString(),
            actor: { kind: revision.actor.kind, name: revision.actor.name },
            surface: revision.surface,
            summary: revision.summary,
            sources: revision.sources,
            reverted_from: revision.revertedFrom,
            redacted_at: revision.redactedAt === null ? null : revision.redactedAt.toISOString(),
          })),
          hidden_count: page.value.hiddenCount,
          next_cursor: page.value.nextCursor,
        },
      }
    },
  })
}
