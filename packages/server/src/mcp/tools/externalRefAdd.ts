import { z } from 'zod'

import type { ExternalRefProviderDeclaration } from '../../externalRefs/provider.ts'
import type { ExternalRefService } from '../../services/externalRefs.ts'
import { everyItemExample, nameExample } from '../externalRefWords.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { externalRefAnswerOf, externalRefRefusalText } from './externalRefAnswers.ts'
import { provenanceArguments, recordIdArgument } from './recordAnswers.ts'
import type { RecordAnswerServices } from './recordGet.ts'
import { staleText } from './staleAnswer.ts'

/**
 * `external_ref_add`: adds a reference from a record to an item in another
 * system, through the external reference service's `add` (VEL-564, ADR-0026).
 * It is a write like any other: it makes a revision, so it needs the revision
 * the agent read and a summary with sources.
 */

const EXTERNAL_REF_ADD_TOOL = 'external_ref_add'

export function externalRefAddTool(externalRefs: Pick<ExternalRefService, 'add'>, answers: RecordAnswerServices, providers: readonly ExternalRefProviderDeclaration[]): McpTool {
  const [provider] = providers

  return defineMcpTool({
    name: EXTERNAL_REF_ADD_TOOL,
    scope: 'workspace',
    title: 'Add a reference to another system',
    description:
      `Adds a reference from a record to an item in another system${everyItemExample(providers)}. The reference keeps a snapshot of the item, so the record shows its name and summary without a call to the other system. Needs edit rights in this workspace, the record’s expected_revision from record_get, and change_summary and sources: the real URLs, file paths or ticket ids that show the item is the right one. Never invent a source. Answers with the reference and the record’s new revision. Remove one with external_ref_remove.`,
    inputShape: {
      record_id: recordIdArgument.describe('The record’s id, in this workspace.'),
      provider: z.string().min(1).max(50).describe(`The provider, from external_ref_kinds in record_get${nameExample(provider)}.`),
      object_type: z
        .string()
        .min(1)
        .max(50)
        .optional()
        .describe(`The kind of item, from external_ref_kinds${nameExample(provider?.objectTypes[0])}. Left out when the address names it.`),
      address: z.string().min(1).max(2000).describe('The item’s id in the other system, or its web address there.'),
      expected_revision: z.number().int().min(1).describe('The record’s revision from record_get. A record that has moved on refuses the change as stale.'),
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace }, args) => {
      const added = await externalRefs.add(caller, workspace.slug, args.record_id, {
        expectedRevision: args.expected_revision,
        provider: args.provider,
        ...(args.object_type === undefined ? {} : { objectType: args.object_type }),
        address: args.address,
        summary: args.change_summary,
        sources: args.sources,
      })

      if (added.kind === 'stale') {
        return staleText(answers, caller, workspace.slug, added.current)
      }

      if (added.kind === 'refused') {
        return { kind: 'refused', message: externalRefRefusalText(added) }
      }

      return {
        kind: 'ok',
        value: { record_id: args.record_id, revision: added.value.revision, ref: externalRefAnswerOf(added.value.ref) },
      }
    },
  })
}
