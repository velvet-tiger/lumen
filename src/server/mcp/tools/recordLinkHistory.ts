import { z } from 'zod'

import type { LinkChangeView } from '../../services/linkHistory.ts'
import { LINK_CHANGE_CURSOR_MAX_CHARACTERS, LINK_CHANGE_PAGE_LIMIT_MAX } from '../../services/linkHistory.ts'
import type { LinkService } from '../../services/links.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { farEndAnswer, recordIdArgument, refusalText } from './recordAnswers.ts'

/**
 * `record_link_history`: the links made and removed from or to a record,
 * newest first, through the link service's `listChanges` (VEL-581,
 * ADR-0018). Links are not part of a record's revisions, so `record_history`
 * does not show them. The far end reads as in `record_get`. A change made
 * from a record the credential cannot see keeps its id, who, where from, why
 * and from what hidden: they belong to that record.
 */

const RECORD_LINK_HISTORY_TOOL = 'record_link_history'

/** Smaller than the REST default, for the same reason as `records_list`. */
const RECORD_LINK_HISTORY_LIMIT_DEFAULT = 20

/** One change as the tool answers it. Pure. */
function changeAnswer(change: LinkChangeView) {
  const { provenance } = change

  return {
    id: change.id,
    action: change.action,
    kind: change.kind,
    label: change.label,
    direction: change.direction === 'outgoing' ? 'out' : 'in',
    at: change.createdAt.toISOString(),
    far: change.far.deleted ? { deleted: true } : farEndAnswer(change.far, null, null),
    actor: provenance === null ? null : { kind: provenance.actor.kind, name: provenance.actor.name },
    surface: provenance?.surface ?? null,
    summary: provenance?.summary ?? null,
    sources: provenance?.sources ?? null,
  }
}

export function recordLinkHistoryTool(links: Pick<LinkService, 'listChanges'>): McpTool {
  return defineMcpTool({
    name: RECORD_LINK_HISTORY_TOOL,
    scope: 'workspace',
    title: 'Get a record’s link history',
    description:
      'Lists the links made (action created) and removed (action deleted) out from a record or in to it, newest first. record_history does not show links. Each change has the kind, the label for this record’s end, the direction, when, and the record at the far end as record_get shows it. A far end in a workspace this credential cannot reach is restricted: its workspace and, for a Person, the name, nothing more. A far end that no longer exists is {deleted: true}. actor, surface (ui, api, mcp, cli), summary and sources say who made the change, from where, why and from what. They belong to the link’s source record, so they, and the change’s id, are null for a change made in to this record from a record this credential cannot see. A credential with a viewer role in any workspace it reaches does not see changes whose far end no longer exists. Pass next_cursor back as cursor for older ones.',
    inputShape: {
      record_id: recordIdArgument.describe('The record’s id, from records_list or a link.'),
      cursor: z.string().min(1).max(LINK_CHANGE_CURSOR_MAX_CHARACTERS).optional().describe('next_cursor from the previous page.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(LINK_CHANGE_PAGE_LIMIT_MAX)
        .optional()
        .describe(`Changes per page, 1 to ${LINK_CHANGE_PAGE_LIMIT_MAX}. Left out: ${RECORD_LINK_HISTORY_LIMIT_DEFAULT}.`),
    },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const page = await links.listChanges(caller, workspace.slug, args.record_id, {
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        limit: args.limit ?? RECORD_LINK_HISTORY_LIMIT_DEFAULT,
      })

      if (page.kind === 'refused') {
        return { kind: 'refused', message: refusalText(page.refusal, page.issues) }
      }

      return { kind: 'ok', value: { changes: page.value.changes.map(changeAnswer), next_cursor: page.value.nextCursor } }
    },
  })
}
