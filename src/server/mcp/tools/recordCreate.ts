import { z } from 'zod'

import { serverInstance } from '../../../instance/server/settings.ts'
import { CLASSIFICATIONS } from '../../records/classification.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { LinkService } from '../../services/links.ts'
import type { RecordService } from '../../services/records.ts'
import { IDEMPOTENCY_KEY_MAX_CHARACTERS } from '../../services/idempotency.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { provenanceArguments, recordIdArgument, recordTypeArgument, refusalText, typeNames, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'
import { writtenRecordAnswer } from './recordGet.ts'

/**
 * `record_create`: makes a record through the record service's
 * `createIdempotent` (VEL-545, ADR-0018). It needs a change summary and
 * sources (decision 63), and an idempotency key, so a retry after a lost
 * answer makes nothing new. It answers with the record in record_get's
 * shape, and `replayed: true` when the key had already made it.
 */

const RECORD_CREATE_TOOL = 'record_create'

export function recordCreateTool(
  registry: RecordTypeRegistry,
  records: Pick<RecordService, 'createIdempotent' | 'ownerNames'>,
  links: Pick<LinkService, 'listForRecord'>,
): McpTool {
  return defineMcpTool({
    name: RECORD_CREATE_TOOL,
    scope: 'workspace',
    title: 'Create a record',
    description: `Creates a record of one type (${typeNames(registry)}) in one workspace. Call type_describe first: it lists the type's statuses, fields, whether it needs an owner and a body, and its classification. Needs change_summary and sources: the real URLs, file paths or ticket ids the content comes from. Never invent a fact or a source; leave out what you do not know. Needs an idempotency_key you choose, new for each new record: if the answer is lost, send the same call again with the same key and it answers with the record already made (replayed: true) instead of making another. Answers with the record as record_get shows it. If its links cannot be read just after, links is null and links_unavailable is true; the write still stands. Next: link_create to link it to other records.`,
    inputShape: {
      type: recordTypeArgument(registry).describe('The record type. types_list says what each is for.'),
      title: z.string().min(1).max(200).describe('The record’s title, up to 200 characters.'),
      status: z.string().min(1).max(100).describe('One of the type’s statuses, from type_describe.'),
      body: z.string().optional().describe('Markdown. Left out: empty, which a type that needs a body refuses.'),
      fields: z.record(z.string(), z.unknown()).optional().describe('The type’s typed fields, as type_describe’s fields schema says. Left out: none.'),
      slug: z.string().min(1).max(100).optional().describe('A short name: lower-case letters, digits and single hyphens. Left out: made from the title.'),
      owner_id: recordIdArgument.nullable().optional().describe(`The id of the current Person in ${serverInstance.personDirectory.name} who owns it. Needed by most types.`),
      tag_ids: z.array(recordIdArgument).optional().describe('Ids of this workspace’s tags, at most 20.'),
      classification: z.enum(CLASSIFICATIONS).nullable().optional().describe('How sensitive it is, if the type has a classification. type_describe says which.'),
      review_by: z.string().nullable().optional().describe('A YYYY-MM-DD review date. Left out: today plus the type’s review interval. Null: no review date.'),
      parent_id: recordIdArgument.nullable().optional().describe('Pages only: the id of the page it sits under. Left out: the top of the handbook.'),
      ...provenanceArguments,
      idempotency_key: z
        .string()
        .min(1)
        .max(IDEMPOTENCY_KEY_MAX_CHARACTERS)
        .describe(`Required. Your own key for this create, up to ${IDEMPOTENCY_KEY_MAX_CHARACTERS} characters, such as a UUID. Use a new one for each new record, and the same one to retry. It counts for 24 hours.`),
    },
    readOnly: false,
    run: async ({ caller, workspace, signal }, args) => {
      const created = await records.createIdempotent(
        caller,
        workspace.slug,
        {
          type: args.type,
          title: args.title,
          status: args.status,
          body: args.body ?? '',
          fields: args.fields ?? {},
          ...(args.slug === undefined ? {} : { slug: args.slug }),
          ...(args.owner_id === undefined ? {} : { ownerId: args.owner_id }),
          ...(args.tag_ids === undefined ? {} : { tagIds: args.tag_ids }),
          ...(args.classification === undefined ? {} : { classification: args.classification }),
          ...(args.review_by === undefined ? {} : { reviewBy: args.review_by }),
          ...(args.parent_id === undefined ? {} : { parentId: args.parent_id }),
          summary: args.change_summary,
          sources: args.sources,
        },
        { idempotencyKey: args.idempotency_key, signal },
      )

      if (created.kind === 'refused') {
        return { kind: 'refused', message: refusalText(created.refusal, created.issues, WRITE_ARGUMENT_NAMES) }
      }

      const answer = await writtenRecordAnswer({ records, links }, caller, workspace.slug, created.value.record)

      return { kind: 'ok', value: { ...answer, replayed: created.value.replayed } }
    },
  })
}
