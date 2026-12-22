import { z } from 'zod'

import type { Caller } from '../../actor.ts'
import type { ExternalRefProviderDeclaration } from '../../externalRefs/provider.ts'
import type { AttachmentService, RecordAttachments } from '../../services/attachments.ts'
import type { ExternalRefService } from '../../services/externalRefs.ts'
import type { LinkService, RecordLinks } from '../../services/links.ts'
import type { RecordService, RecordView } from '../../services/records.ts'
import { oneItemExample } from '../externalRefWords.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool, McpToolOutcome } from '../mcpServer.ts'
import { externalRefRefusalText, externalRefsAnswerOf } from './externalRefAnswers.ts'
import { linkGroups, ownerAnswer, refusalText, tagNames } from './recordAnswers.ts'

/**
 * `record_get`: one record in full, with its links both ways, through the
 * record and link services. A link's far end in a workspace the credential
 * cannot reach comes back restricted: its workspace only, Persons included.
 * Never its title (ADR-0008, ADR-0031).
 *
 * It also lists the record's attachments, as metadata only (VEL-530,
 * ADR-0023). No MCP tool uploads or downloads a file yet. And it lists its
 * external references, such as Kelpie items, with the kinds its type takes
 * (VEL-564, ADR-0026).
 */

const RECORD_GET_TOOL = 'record_get'

/** What record_get answers, and the write tools answer with: the record in full, with its links. */
export type RecordAnswer = ReturnType<typeof recordAnswerOf>

/** A record with everything but its links. */
function envelopeAnswerOf(view: RecordView, ownerNames: ReadonlyMap<string, string>) {
  return {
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
  }
}

function recordAnswerOf(view: RecordView, ownerNames: ReadonlyMap<string, string>, linked: RecordLinks) {
  return { ...envelopeAnswerOf(view, ownerNames), links: linkGroups(linked), links_truncated: linked.truncated }
}

/** What a write tool answers once its write committed: the record with its links, or without them when they could not be read. */
export type WrittenRecordAnswer =
  | RecordAnswer
  | (ReturnType<typeof envelopeAnswerOf> & { readonly links: null; readonly links_truncated: null; readonly links_unavailable: true })

/** The services a record answer reads: the owner's name and the record's links. */
export interface RecordAnswerServices {
  readonly records: Pick<RecordService, 'ownerNames'>
  readonly links: Pick<LinkService, 'listForRecord'>
}

/**
 * A record as record_get shows it, read with the caller's reach: its owner's
 * name, and its links both ways. Refused when its links cannot be read: the
 * record was hard-deleted since, the caller lost their role since, or, for a
 * viewer, a page turned back to a draft. An archived record still answers.
 */
export async function recordAnswer(services: RecordAnswerServices, caller: Caller, workspaceSlug: string, view: RecordView): Promise<McpToolOutcome<RecordAnswer>> {
  const linked = await services.links.listForRecord(caller, workspaceSlug, view.id)

  if (linked.kind === 'refused') {
    return { kind: 'refused', message: refusalText(linked.refusal, linked.issues) }
  }

  // Named by the owner id this answer shows, the same way records_list names owners.
  const ownerNames = await services.records.ownerNames(caller, view.ownerId === null ? [] : [view.ownerId])

  return { kind: 'ok', value: recordAnswerOf(view, ownerNames, linked.value) }
}

/**
 * A record a write has just saved, as record_get shows it. Committed writes
 * only: a stale write saved nothing, so it uses `recordAnswer` instead. The write stands, so a refused read of its links, such as a role
 * lost in between, must not read as "nothing saved": the record comes back as
 * the write gave it, with `links: null` and `links_unavailable: true`.
 */
export async function writtenRecordAnswer(services: RecordAnswerServices, caller: Caller, workspaceSlug: string, view: RecordView): Promise<WrittenRecordAnswer> {
  const answer = await recordAnswer(services, caller, workspaceSlug, view)

  if (answer.kind === 'ok') {
    return answer.value
  }

  const ownerNames = await services.records.ownerNames(caller, view.ownerId === null ? [] : [view.ownerId])

  return { ...envelopeAnswerOf(view, ownerNames), links: null, links_truncated: null, links_unavailable: true }
}

/** One attachment as record_get shows it: what the file is, never its bytes or where they are stored. */
function attachmentsAnswerOf(listed: RecordAttachments) {
  return {
    attachments: listed.attachments.map((attachment) => ({
      id: attachment.id,
      file_name: attachment.fileName,
      content_type: attachment.contentType,
      size_bytes: attachment.sizeBytes,
      created_at: attachment.createdAt.toISOString(),
    })),
    attachments_truncated: listed.truncated,
  }
}

export function recordGetTool(
  records: Pick<RecordService, 'get' | 'ownerNames'>,
  links: Pick<LinkService, 'listForRecord'>,
  attachments: Pick<AttachmentService, 'list'>,
  externalRefs: Pick<ExternalRefService, 'list'>,
  providers: readonly ExternalRefProviderDeclaration[],
): McpTool {
  return defineMcpTool({
    name: RECORD_GET_TOOL,
    scope: 'workspace',
    title: 'Get a record',
    description:
      `Gets one record: its envelope, typed fields, markdown body, links, attachments and external references. Attachments are listed by id, file name, content type, size and upload time; their files cannot be read or added over MCP. Links are grouped by kind, label and direction (out from this record, in to it). A far end in a workspace this credential cannot reach is restricted: its workspace, nothing more. A stored link whose source record this credential can read carries its link_id, which link_delete takes on that source. External references name an item in another system${oneItemExample(providers)}, with a snapshot of it; gone set to true means the item is no longer there. external_ref_kinds lists the kinds this record takes, and lumen_guide explains how to follow one. revision is the current revision. Next: record_history for who changed it and why, or record_get on a linked record with its workspace_id.`,
    inputShape: { record_id: z.string().min(1).max(200).describe('The record’s id, from records_list or a link.') },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const found = await records.get(caller, workspace.slug, args.record_id)

      if (found.kind === 'refused') {
        return { kind: 'refused', message: refusalText(found.refusal, found.issues) }
      }

      const answer = await recordAnswer({ records, links }, caller, workspace.slug, found.value)

      if (answer.kind === 'refused') {
        return answer
      }

      // Refused only as the links were: the record went, or the caller's reach changed, since it was read.
      const listed = await attachments.list(caller, workspace.slug, found.value.id)

      if (listed.kind === 'refused') {
        return { kind: 'refused', message: refusalText(listed.refusal, listed.issues) }
      }

      const references = await externalRefs.list(caller, workspace.slug, found.value.id)

      if (references.kind === 'refused') {
        return { kind: 'refused', message: externalRefRefusalText(references) }
      }

      return { kind: 'ok', value: { ...answer.value, ...attachmentsAnswerOf(listed.value), ...externalRefsAnswerOf(references.value) } }
    },
  })
}
