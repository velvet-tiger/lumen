import { z } from 'zod'

import type { ExternalRefService } from '../../services/externalRefs.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { externalRefAnswerOf, externalRefRefusalText } from './externalRefAnswers.ts'
import { provenanceArguments, recordIdArgument } from './recordAnswers.ts'
import type { RecordAnswerServices } from './recordGet.ts'
import { staleText } from './staleAnswer.ts'

/**
 * `external_ref_remove`: removes a reference from a record, through the
 * external reference service's `remove` (VEL-564, ADR-0026). The item in the
 * other system is not changed. The removal is a revision, so it needs the
 * revision the agent read and a summary with sources.
 */

const EXTERNAL_REF_REMOVE_TOOL = 'external_ref_remove'

export function externalRefRemoveTool(externalRefs: Pick<ExternalRefService, 'remove'>, answers: RecordAnswerServices): McpTool {
  return defineMcpTool({
    name: EXTERNAL_REF_REMOVE_TOOL,
    scope: 'workspace',
    title: 'Remove a reference to another system',
    description:
      'Removes a reference from a record. The item in the other system is not changed. Needs edit rights in this workspace, the record’s expected_revision from record_get, and change_summary and sources: the real URLs, file paths or ticket ids that show the reference is wrong or has ended. Never invent a source. Answers with the removed reference and the record’s new revision.',
    inputShape: {
      record_id: recordIdArgument.describe('The record’s id, in this workspace.'),
      ref_id: z.string().min(1).max(200).describe('The reference’s id, from record_get’s external_refs.'),
      expected_revision: z.number().int().min(1).describe('The record’s revision from record_get. A record that has moved on refuses the change as stale.'),
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace }, args) => {
      const removed = await externalRefs.remove(caller, workspace.slug, args.record_id, args.ref_id, {
        expectedRevision: args.expected_revision,
        summary: args.change_summary,
        sources: args.sources,
      })

      if (removed.kind === 'stale') {
        return staleText(answers, caller, workspace.slug, removed.current)
      }

      if (removed.kind === 'refused') {
        return { kind: 'refused', message: externalRefRefusalText(removed) }
      }

      return {
        kind: 'ok',
        value: { record_id: args.record_id, revision: removed.value.revision, ref: externalRefAnswerOf(removed.value.ref) },
      }
    },
  })
}
