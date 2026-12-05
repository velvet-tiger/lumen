import { z } from 'zod'

import { TAG_NAME_MAX_CHARACTERS } from '../../db/schema/index.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import { snippetText } from '../../search/snippet.ts'
import type { SearchInput, SearchResultView, SearchService } from '../../services/search.ts'
import { SEARCH_CURSOR_MAX_CHARACTERS, SEARCH_PAGE_LIMIT_MAX, SEARCH_TEXT_MAX_CHARACTERS } from '../../services/search.ts'
import type { WorkspaceService } from '../../services/workspaces.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { resolveWorkspaceArgument, UNKNOWN_WORKSPACE_MESSAGE } from '../workspaceArgument.ts'
import { recordTypeArgument, refusalText, typeNames } from './recordAnswers.ts'

/**
 * `search`: full-text search over every record the credential can read,
 * through the search service, as the REST search route does (VEL-538). A
 * global tool: with no `workspace` it searches every workspace the credential
 * reaches, so it cannot take `workspace_id`, which the registry keeps for
 * workspace-scoped tools. `workspace` takes the same id.
 *
 * Each result's snippet is plain text, with each matched word wrapped in
 * `**`. One string costs fewer tokens than a list of segments.
 */

const SEARCH_TOOL = 'search'

/** Smaller than the REST default: a result is read by a model, not scrolled past. */
const SEARCH_TOOL_LIMIT_DEFAULT = 10

/** The service's input names its issues can name, as this tool calls them. */
const ARGUMENT_NAMES: Readonly<Record<string, string>> = {
  q: 'query',
  ownerId: 'owner_id',
  includeArchived: 'include_archived',
}

/** What the record service's words would say wrongly about a search. */
const SEARCH_CURSOR_WORDS = 'invalid_cursor: Pass back a next_cursor from the same search, with the same query and filters.'

function resultAnswer(view: SearchResultView) {
  return {
    id: view.id,
    workspace_id: view.workspace.id,
    workspace_name: view.workspace.name,
    type: view.type,
    title: view.title,
    status: view.status,
    archived: view.archived,
    owner: view.owner,
    tags: view.tags,
    updated_at: view.updatedAt.toISOString(),
    snippet: snippetText(view.snippet),
  }
}

export function searchTool(
  registry: RecordTypeRegistry,
  search: Pick<SearchService, 'search'>,
  workspaces: Pick<WorkspaceService, 'listForActor'>,
): McpTool {
  return defineMcpTool({
    name: SEARCH_TOOL,
    scope: 'global',
    title: 'Search records',
    description: `Full-text search over the records (${typeNames(registry)}) this credential can read, in every workspace it reaches unless workspace names one. Matches titles first, then typed fields, then the body, with English word stems. The query takes quoted phrases, "or", and a leading - to leave a word out. A query every record could satisfy by lacking words matches nothing: negated words alone, or a word joined with or -word (acme or -vendor). Each result has the id, workspace, type, title, status, owner, tags, last update and a short snippet of the body with each matched word wrapped in ** (the body is markdown, so ** can also appear as written). Ended vendors and other statuses a list hides are included. Pass next_cursor back as cursor, with the same query and filters, for the next page. Next: record_get with the result's workspace_id and id.`,
    inputShape: {
      query: z.string().trim().min(1).max(SEARCH_TEXT_MAX_CHARACTERS).describe('What to look for: words, "a quoted phrase", or, -word.'),
      workspace: z.string().min(1).max(200).optional().describe('Only this workspace, by its id from workspaces_list. Left out: every workspace this credential reaches.'),
      type: recordTypeArgument(registry).optional().describe('Only records of this type. types_list says what each is for.'),
      status: z.string().min(1).max(100).optional().describe('Only records with this status. type_describe lists each type’s statuses.'),
      owner_id: z.string().min(1).max(200).optional().describe('Only records this Person owns, by their record id.'),
      tag: z
        .string()
        .max(TAG_NAME_MAX_CHARACTERS * 2)
        .optional()
        .describe('Only records with the tag of this name, ignoring case. Needs workspace: each workspace has its own tags. A name the workspace has no tag for is refused.'),
      include_archived: z.boolean().optional().describe('True to include archived records. Left out: current records only.'),
      cursor: z.string().min(1).max(SEARCH_CURSOR_MAX_CHARACTERS).optional().describe('next_cursor from the previous page of the same search.'),
      limit: z.number().int().min(1).max(SEARCH_PAGE_LIMIT_MAX).optional().describe(`Results per page, 1 to ${SEARCH_PAGE_LIMIT_MAX}. Left out: ${SEARCH_TOOL_LIMIT_DEFAULT}.`),
    },
    readOnly: true,
    run: async ({ caller }, args) => {
      let workspaceSlug: string | undefined

      if (args.workspace !== undefined) {
        const resolution = await resolveWorkspaceArgument(workspaces, caller.actor, args.workspace)

        if (resolution.kind === 'refused') {
          return { kind: 'refused', message: resolution.message }
        }

        workspaceSlug = resolution.workspace.slug
      }

      const input: SearchInput = {
        q: args.query,
        ...(workspaceSlug === undefined ? {} : { workspace: workspaceSlug }),
        ...(args.type === undefined ? {} : { type: args.type }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.owner_id === undefined ? {} : { ownerId: args.owner_id }),
        ...(args.tag === undefined ? {} : { tag: args.tag }),
        ...(args.include_archived === undefined ? {} : { includeArchived: args.include_archived }),
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        limit: args.limit ?? SEARCH_TOOL_LIMIT_DEFAULT,
      }
      const page = await search.search(caller, input)

      if (page.kind === 'refused') {
        switch (page.refusal) {
          case 'not_found':
            // The workspace was reached a moment ago; access ended in between.
            return { kind: 'refused', message: UNKNOWN_WORKSPACE_MESSAGE }
          case 'invalid_cursor':
            return { kind: 'refused', message: SEARCH_CURSOR_WORDS }
          default:
            return { kind: 'refused', message: refusalText(page.refusal, page.issues, ARGUMENT_NAMES) }
        }
      }

      return { kind: 'ok', value: { results: page.value.results.map(resultAnswer), next_cursor: page.value.nextCursor } }
    },
  })
}
