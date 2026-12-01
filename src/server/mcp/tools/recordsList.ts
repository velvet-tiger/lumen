import { z } from 'zod'

import { isRecordSort, RECORD_SORTS } from '../../records/recordSorts.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { ListRecordsInput, RecordService, RecordView } from '../../services/records.ts'
import { RECORD_CURSOR_MAX_CHARACTERS, RECORD_PAGE_LIMIT_MAX, RECORD_TITLE_MAX_CHARACTERS } from '../../services/records.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { ownerAnswer, ownerNamesById, recordTypeArgument, refusalText, tagNames, typeNames } from './recordAnswers.ts'

/**
 * `records_list`: a page of one type's records in a workspace, through the
 * record service's `list`, as the REST list route does. Rows leave out the
 * body and most fields, since agents pay for every token: `record_get` has
 * those. A row shows the type's list columns, such as a vendor's renewal date.
 */

const RECORDS_LIST_TOOL = 'records_list'

/** Smaller than the REST default: a row is read by a model, not scrolled past. */
const RECORDS_LIST_LIMIT_DEFAULT = 25

/** The service's input names, as this tool calls them. */
const ARGUMENT_NAMES: Readonly<Record<string, string>> = {
  ownerId: 'owner_id',
  includeArchived: 'include_archived',
  includeHidden: 'include_hidden',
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

export function recordsListTool(registry: RecordTypeRegistry, records: Pick<RecordService, 'list' | 'listOwnerCandidates'>): McpTool {
  return defineMcpTool({
    name: RECORDS_LIST_TOOL,
    scope: 'workspace',
    title: 'List records',
    description: `Lists records of one type (${typeNames(registry)}) in a workspace, in the type's own order unless sort says otherwise. Finds a record by part of its title with title. Each row has the id, title, status, owner, tags, review date and the type's list columns, but not the body. Pass next_cursor back as cursor for the next page. Next: record_get with an id for the whole record and its links.`,
    inputShape: {
      type: recordTypeArgument(registry).describe('The record type to list. types_list says what each is for.'),
      title: z.string().max(RECORD_TITLE_MAX_CHARACTERS).optional().describe('Only records whose title holds this text, ignoring case.'),
      status: z.string().min(1).max(100).optional().describe('Only records with this status. type_describe lists each type’s statuses.'),
      owner_id: idArgument.optional().describe('Only records this Person owns, by their record id.'),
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
      // Names only when a row has an owner. Every member may see current Persons' names (decision 22).
      const ownerNames = page.value.records.some((view) => view.ownerId !== null) ? ownerNamesById(await records.listOwnerCandidates(caller)) : new Map<string, string>()

      return {
        kind: 'ok',
        value: { records: page.value.records.map((view) => rowAnswer(view, columns, ownerNames)), next_cursor: page.value.nextCursor },
      }
    },
  })
}
