import type { WorkspaceService } from '../../services/workspaces.ts'
import type { McpTool } from '../mcpServer.ts'
import { workspacesListTool } from './workspacesList.ts'

/** Every tool `/mcp` offers. Add a new tool here. */
export function shippedMcpTools(workspaces: Pick<WorkspaceService, 'listForActor'>): readonly McpTool[] {
  return [workspacesListTool(workspaces)]
}
