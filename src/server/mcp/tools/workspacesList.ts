import { z } from 'zod'

import type { WorkspaceService } from '../../services/workspaces.ts'
import { workspaceRoleSchema } from '../../workspaceRole.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `workspaces_list`: the workspaces the credential reaches, with its role in
 * each. Every workspace-scoped tool takes one of these ids as `workspace_id`.
 * For an API key the role is the lower of the key's role and its person's
 * role there (ADR-0015). A read, so it records no audit entry.
 */

const WORKSPACES_LIST_TOOL = 'workspaces_list'

const workspaceSchema = z.object({
  id: z.string().describe('Pass this as workspace_id to workspace-scoped tools.'),
  slug: z.string(),
  name: z.string(),
  role: workspaceRoleSchema.describe('What this credential may do in the workspace: owner, editor or viewer.'),
})

export function workspacesListTool(workspaces: Pick<WorkspaceService, 'listForActor'>): McpTool {
  return defineMcpTool({
    name: WORKSPACES_LIST_TOOL,
    scope: 'global',
    title: 'List workspaces',
    description: 'Lists the workspaces this credential can reach, with its role in each. Use an id from here as workspace_id in other tools.',
    inputShape: {},
    outputShape: { workspaces: z.array(workspaceSchema) },
    readOnly: true,
    run: async ({ caller }) => {
      const reached = await workspaces.listForActor(caller.actor)

      return { kind: 'ok', value: { workspaces: reached.map(({ id, slug, name, role }) => ({ id, slug, name, role })) } }
    },
  })
}
