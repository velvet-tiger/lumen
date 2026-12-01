import { z } from 'zod'

import type { LinkService } from '../../services/links.ts'
import type { RecordService } from '../../services/records.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { linkGroups, ownerAnswer, refusalText, tagNames } from './recordAnswers.ts'

/**
 * `record_get`: one record in full, with its links both ways, through the
 * record and link services. A link's far end in a workspace the credential
 * cannot reach comes back restricted: its workspace and, for a current
 * Person, the name. Never its title (ADR-0008).
 */

const RECORD_GET_TOOL = 'record_get'

export function recordGetTool(records: Pick<RecordService, 'get' | 'ownerNames'>, links: Pick<LinkService, 'listForRecord'>): McpTool {
  return defineMcpTool({
    name: RECORD_GET_TOOL,
    scope: 'workspace',
    title: 'Get a record',
    description:
      'Gets one record: its envelope, typed fields, markdown body and links. Links are grouped by kind, label and direction (out from this record, in to it). A far end in a workspace this credential cannot reach is restricted: its workspace and, for a Person, the name, nothing more. revision is the current revision. Next: record_history for who changed it and why, or record_get on a linked record with its workspace_id.',
    inputShape: { record_id: z.string().min(1).max(200).describe('The record’s id, from records_list or a link.') },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const found = await records.get(caller, workspace.slug, args.record_id)

      if (found.kind === 'refused') {
        return { kind: 'refused', message: refusalText(found.refusal, found.issues) }
      }

      const linked = await links.listForRecord(caller, workspace.slug, args.record_id)

      // The record was there a moment ago. An archived record still answers, so this is a hard
      // delete since, a role lost since, or, for a viewer, a page turned back to a draft.
      if (linked.kind === 'refused') {
        return { kind: 'refused', message: refusalText(linked.refusal, linked.issues) }
      }

      const view = found.value
      // Named by the owner id this answer shows, the same way records_list names owners.
      const ownerNames = await records.ownerNames(caller, view.ownerId === null ? [] : [view.ownerId])

      return {
        kind: 'ok',
        value: {
          id: view.id,
          workspace_id: view.workspaceId,
          type: view.type,
          title: view.title,
          slug: view.slug,
          status: view.status,
          owner: ownerAnswer(view.ownerId, ownerNames),
          tags: tagNames(view.tags),
          classification: view.classification,
          review_by: view.reviewBy,
          revision: view.revision,
          archived: view.archivedAt !== null,
          updated_at: view.updatedAt.toISOString(),
          fields: view.fields,
          body: view.body,
          links: linkGroups(linked.value),
          links_truncated: linked.value.truncated,
        },
      }
    },
  })
}
