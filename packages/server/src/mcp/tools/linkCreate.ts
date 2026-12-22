import { z } from 'zod'

import { RECORD_LINK_NOTE_MAX_CHARACTERS } from '../../db/schema/index.ts'
import type { LinkService } from '../../services/links.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { provenanceArguments, recordIdArgument, refusalText, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'

/**
 * `link_create`: links a record to another through the link service's
 * `create` (VEL-545, ADR-0008). The source record is in the workspace named;
 * the target may be in any workspace the credential reaches. It needs a
 * change summary and sources, which the link's change row keeps (ADR-0018).
 */

const LINK_CREATE_TOOL = 'link_create'

export function linkCreateTool(links: Pick<LinkService, 'create'>): McpTool {
  return defineMcpTool({
    name: LINK_CREATE_TOOL,
    scope: 'workspace',
    title: 'Link two records',
    description:
      'Links a record (the source, in this workspace) to another record (the target, in any workspace this credential reaches) with a kind the source’s type declares for the target’s type. type_describe lists each type’s links. Needs edit rights in the source’s workspace. Needs change_summary and sources: the real URLs, file paths or ticket ids that show the two are related. Never invent a link. Answers with the link_id, which link_delete takes.',
    inputShape: {
      record_id: recordIdArgument.describe('The source record’s id, in this workspace.'),
      target_id: recordIdArgument.describe('The target record’s id, in any workspace this credential reaches.'),
      kind: z.string().min(1).max(100).describe('The link kind, such as hosted_on. type_describe lists the kinds the source’s type declares.'),
      note: z.string().max(RECORD_LINK_NOTE_MAX_CHARACTERS).nullable().optional().describe(`A short note on the link, up to ${RECORD_LINK_NOTE_MAX_CHARACTERS} characters.`),
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace, signal }, args) => {
      const created = await links.create(
        caller,
        workspace.slug,
        args.record_id,
        {
          targetId: args.target_id,
          kind: args.kind,
          ...(args.note === undefined ? {} : { note: args.note }),
          summary: args.change_summary,
          sources: args.sources,
        },
        { signal },
      )

      if (created.kind === 'refused') {
        return { kind: 'refused', message: refusalText(created.refusal, created.issues, WRITE_ARGUMENT_NAMES) }
      }

      const link = created.value
      const far = link.far

      // A link just made has a target the caller reached, so it is never restricted.
      if (far.restricted || link.id === null) {
        throw new Error('link_create: the link service answered a new link without its id or target')
      }

      return {
        kind: 'ok',
        value: {
          link_id: link.id,
          record_id: args.record_id,
          kind: link.kind,
          label: link.label,
          note: link.note,
          target: { id: far.id, workspace_id: far.workspace.id, type: far.type, title: far.title, status: far.status, archived: far.archived },
        },
      }
    },
  })
}
