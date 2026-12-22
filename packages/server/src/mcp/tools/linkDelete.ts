import type { LinkService } from '../../services/links.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { provenanceArguments, recordIdArgument, refusalText, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'

/**
 * `link_delete`: removes a link a record makes, through the link service's
 * `remove` (VEL-545). Only a link out from the record named. An owner link is
 * not a link here: it changes with the record's owner_id. It needs a change
 * summary and sources, which the link's change row keeps (ADR-0018).
 */

const LINK_DELETE_TOOL = 'link_delete'

/** `not_found` here can mean the link: the record service's words would say only "record". */
const LINK_NOT_FOUND =
  'not_found: No link with that link_id goes out from that record in this workspace, for this credential. record_get on the record lists its links with their link_id.'

export function linkDeleteTool(links: Pick<LinkService, 'remove'>): McpTool {
  return defineMcpTool({
    name: LINK_DELETE_TOOL,
    scope: 'workspace',
    title: 'Remove a link',
    description:
      'Removes a link that goes out from a record in this workspace. record_get on the source record gives each removable link’s link_id. An owner link cannot be removed: change the record’s owner_id with record_update instead. Needs change_summary, saying why, and sources: the real URLs, file paths or ticket ids that show the link is wrong or ended. Never invent a source.',
    inputShape: {
      record_id: recordIdArgument.describe('The source record’s id, in this workspace: the record the link goes out from.'),
      link_id: recordIdArgument.describe('The link’s link_id, from record_get on the source record.'),
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace, signal }, args) => {
      const removed = await links.remove(caller, workspace.slug, args.record_id, args.link_id, { summary: args.change_summary, sources: args.sources }, { signal })

      if (removed.kind === 'refused') {
        return { kind: 'refused', message: removed.refusal === 'not_found' ? LINK_NOT_FOUND : refusalText(removed.refusal, removed.issues, WRITE_ARGUMENT_NAMES) }
      }

      return { kind: 'ok', value: { removed: true, link_id: args.link_id } }
    },
  })
}
