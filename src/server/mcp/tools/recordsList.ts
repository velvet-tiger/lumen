import { z } from 'zod'

import { TAG_NAME_MAX_CHARACTERS } from '../../db/schema/index.ts'
import { isRecordSort, RECORD_SORTS } from '../../records/recordSorts.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { ListRecordsInput, RecordService, RecordView } from '../../services/records.ts'
import { RECORD_CURSOR_MAX_CHARACTERS, RECORD_PAGE_LIMIT_MAX, RECORD_TITLE_MAX_CHARACTERS } from '../../services/records.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { ownerAnswer, recordTypeArgument, refusalText, tagNames, typeNames } from './recordAnswers.ts'

/**
 * `records_list`: a page of one type's records in a workspace, through the
 * record service's `list`, as the REST list route does. Rows leave out the
 * body and most fields, since agents pay for every token: `record_get` has
 * those. A row shows the type's list columns, such as a vendor's renewal date.
 */

const RECORDS_LIST_TOOL = 'records_list'

/** Smaller than the REST default: a row is read by a model, not scrolled past. */
const RECORDS_LIST_LIMIT_DEFAULT = 25

/**
 * The service's input names its issues can name, as this tool calls them.
 * The tool's schema checks every other argument as the service would, so
 * only these two reach the service with a problem: an owner id holding a
 * NUL, and a tag name with a hidden character.
 */
const ARGUMENT_NAMES: Readonly<Record<string, string>> = {
  ownerId: 'owner_id',
  tagName: 'tag',
}

const idArgument = z.string().min(1).max(200)

function rowAnswer(view: RecordView, columns: readonly string[], ownerNames: ReadonlyMap<string, string>) {
  return {
    id: view.id,
    title: view.title,
    status: view.status,
    owner: ownerAnswer(view.ownerId, ownerNames),
    tags: tagNames(view.tags),
    review_by: view.reviewBy,
    archived: view.archivedAt !== null,
    columns: Object.fromEntries(columns.map((key) => [key, view.fields[key] ?? null])),
  }
}

export function recordsListTool(registry: RecordTypeRegistry, records: Pick<RecordService, 'list' | 'ownerNames'>): McpTool {
  return defineMcpTool({
    name: RECORDS_LIST_TOOL,
    scope: 'workspace',
    title: 'List records',
    description: `Lists records of one type (${typeNames(registry)}) in one workspace per call, in the type's own order unless sort says otherwise. Finds records by part of the title with title, and by business area with tag. To find a record by name in every workspace, call it once for each workspace from workspaces_list. Each row has the id, title, status, owner, tags, review date and the type's list columns, but not the body. Pass next_cursor back as cursor for the next page. Next: record_get with an id for the whole record and its links.`,
    inputShape: {
      type: recordTypeArgument(registry).describe('The record type to list. types_list says what each is for.'),
      // Trimmed first, so a padded title is accepted here exactly as on REST, which trims in the service.
      title: z.string().trim().max(RECORD_TITLE_MAX_CHARACTERS).optional().describe('Only records whose title holds this text, ignoring case.'),
      status: z.string().min(1).max(100).optional().describe('Only records with this status. type_describe lists each type’s statuses.'),
      owner_id: idArgument.optional().describe('Only records this Person owns, by their record id.'),
      tag: z
        .string()
        .max(TAG_NAME_MAX_CHARACTERS * 2)
        .optional()
        .describe('Only records with the tag of this name, such as an area of the business, ignoring case. Archived tags match too. A name the workspace has no tag for is refused.'),
      include_archived: z.boolean().optional().describe('True to include archived records. Left out: current records only.'),
      include_hidden: z.boolean().optional().describe('True to include the statuses the type’s list hides, such as an ended vendor.'),
      sort: z
        .string()
        .max(120)
        .optional()
        .describe(`One of ${RECORD_SORTS.join(', ')}, or field:<name> for a date field type_describe lists under sorts. Left out: the type's default sort.`),
      cursor: z.string().min(1).max(RECORD_CURSOR_MAX_CHARACTERS).optional().describe('next_cursor from the previous page, with the same type and sort.'),
      limit: z.number().int().min(1).max(RECORD_PAGE_LIMIT_MAX).optional().describe(`Rows per page, 1 to ${RECORD_PAGE_LIMIT_MAX}. Left out: ${RECORDS_LIST_LIMIT_DEFAULT}.`),
    },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const { sort } = args

      if (sort !== undefined && !isRecordSort(sort)) {
        return { kind: 'refused', message: refusalText('invalid_input', [{ path: 'sort', message: 'Use a built-in sort or field:<name>' }]) }
      }

      const input: ListRecordsInput = {
        type: args.type,
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.owner_id === undefined ? {} : { ownerId: args.owner_id }),
        ...(args.tag === undefined ? {} : { tagName: args.tag }),
        ...(args.include_archived === undefined ? {} : { includeArchived: args.include_archived }),
        ...(args.include_hidden === undefined ? {} : { includeHidden: args.include_hidden }),
        ...(sort === undefined ? {} : { sort }),
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        limit: args.limit ?? RECORDS_LIST_LIMIT_DEFAULT,
      }
      const page = await records.list(caller, workspace.slug, input)

      if (page.kind === 'refused') {
        return { kind: 'refused', message: refusalText(page.refusal, page.issues, ARGUMENT_NAMES) }
      }

      const columns = registry.find(args.type)?.listColumns ?? []
      const ownerNames = await records.ownerNames(
        caller,
        page.value.records.flatMap((view) => (view.ownerId === null ? [] : [view.ownerId])),
      )

      return {
        kind: 'ok',
        value: { records: page.value.records.map((view) => rowAnswer(view, columns, ownerNames)), next_cursor: page.value.nextCursor },
      }
    },
  })
}
