import { z } from 'zod'

import { serverInstance } from '../../../instance/server/settings.ts'
import { CLASSIFICATIONS } from '../../records/classification.ts'
import type { LinkService } from '../../services/links.ts'
import type { RecordChangeInput, RecordService } from '../../services/records.ts'
import { REVISION_NUMBER_MAX } from '../../services/revisionHistory.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { provenanceArguments, recordIdArgument, refusalText, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'
import { writtenRecordAnswer } from './recordGet.ts'
import { staleText } from './staleAnswer.ts'

/**
 * `record_update`: changes a record through the record service's `update`
 * (VEL-545). It names the revision it was based on. When the record has moved
 * on, nothing changes and the refusal holds the record as it is now, so the
 * agent re-reads rather than overwrites (plan §9.1). It needs a change
 * summary and sources (decision 63).
 */

const RECORD_UPDATE_TOOL = 'record_update'

/** The revision a change is based on, as `record_get` gives it. */
export const expectedRevisionArgument = z
  .number()
  .int()
  .min(1)
  .max(REVISION_NUMBER_MAX)
  .describe('The record’s revision you read and based this change on, from record_get. A record that has moved on refuses the change as stale.')

export function recordUpdateTool(records: Pick<RecordService, 'update' | 'ownerNames'>, links: Pick<LinkService, 'listForRecord'>): McpTool {
  return defineMcpTool({
    name: RECORD_UPDATE_TOOL,
    scope: 'workspace',
    title: 'Update a record',
    description:
      'Changes a record. Read it with record_get first, and pass its revision as expected_revision. Only the arguments you pass change; fields and tag_ids each replace the whole. If someone changed the record since, nothing is saved and the refusal says stale and holds the record as it is now: redo your change on that version. Needs change_summary and sources: the real URLs, file paths or ticket ids the change comes from. Never invent a fact or a source. Answers with the record as record_get shows it. If its links cannot be read just after, links is null and links_unavailable is true; the write still stands.',
    inputShape: {
      record_id: recordIdArgument.describe('The record’s id, from records_list or a link.'),
      expected_revision: expectedRevisionArgument,
      title: z.string().min(1).max(200).optional().describe('A new title, up to 200 characters.'),
      status: z.string().min(1).max(100).optional().describe('A new status, one of the type’s from type_describe.'),
      body: z.string().optional().describe('The whole new markdown body.'),
      fields: z.record(z.string(), z.unknown()).optional().describe('All of the type’s typed fields, replacing the ones it has. Pass every field you want to keep.'),
      slug: z.string().min(1).max(100).optional().describe('A new short name: lower-case letters, digits and single hyphens.'),
      owner_id: recordIdArgument.nullable().optional().describe(`The id of a current Person in ${serverInstance.personDirectory.name} who owns it.`),
      tag_ids: z.array(recordIdArgument).optional().describe('All of the record’s tag ids, replacing the ones it has, at most 20.'),
      classification: z.enum(CLASSIFICATIONS).nullable().optional().describe('How sensitive it is, if the type has a classification.'),
      review_by: z.string().nullable().optional().describe('A YYYY-MM-DD review date. Null: no review date.'),
      ...provenanceArguments,
    },
    readOnly: false,
    run: async ({ caller, workspace, signal }, args) => {
      const changes: RecordChangeInput = {
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.body === undefined ? {} : { body: args.body }),
        ...(args.fields === undefined ? {} : { fields: args.fields }),
        ...(args.slug === undefined ? {} : { slug: args.slug }),
        ...(args.owner_id === undefined ? {} : { ownerId: args.owner_id }),
        ...(args.tag_ids === undefined ? {} : { tagIds: args.tag_ids }),
        ...(args.classification === undefined ? {} : { classification: args.classification }),
        ...(args.review_by === undefined ? {} : { reviewBy: args.review_by }),
      }
      const updated = await records.update(
        caller,
        workspace.slug,
        args.record_id,
        { expectedRevision: args.expected_revision, changes, summary: args.change_summary, sources: args.sources },
        { signal },
      )

      if (updated.kind === 'refused') {
        return { kind: 'refused', message: refusalText(updated.refusal, updated.issues, WRITE_ARGUMENT_NAMES) }
      }

      if (updated.kind === 'stale') {
        return staleText({ records, links }, caller, workspace.slug, updated.current)
      }

      return { kind: 'ok', value: await writtenRecordAnswer({ records, links }, caller, workspace.slug, updated.value) }
    },
  })
}
