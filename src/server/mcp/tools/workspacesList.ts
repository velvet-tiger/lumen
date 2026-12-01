import type { WorkspaceService } from '../../services/workspaces.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `workspaces_list`: the workspaces the credential reaches, with its role in
 * each. Every workspace-scoped tool takes one of these ids as `workspace_id`.
 * For an API key the role is the lower of the key's role and its person's
 * role there (ADR-0015). A read, so it records no audit entry.
 */

const WORKSPACES_LIST_TOOL = 'workspaces_list'

export function workspacesListTool(workspaces: Pick<WorkspaceService, 'listForActor'>): McpTool {
  return defineMcpTool({
    name: WORKSPACES_LIST_TOOL,
    scope: 'global',
    title: 'List workspaces',
    description:
      'Lists the workspaces this credential can reach: id, slug, name, and its role there (owner, editor or viewer). Pass an id as workspace_id to the other tools.',
    inputShape: {},
    readOnly: true,
    run: async ({ caller }) => {
      const reached = await workspaces.listForActor(caller.actor)

      return { kind: 'ok', value: { workspaces: reached.map(({ id, slug, name, role }) => ({ id, slug, name, role })) } }
    },
  })
}
