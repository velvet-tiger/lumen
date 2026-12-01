import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { LinkService } from '../../services/links.ts'
import type { RecordService } from '../../services/records.ts'
import type { WorkspaceService } from '../../services/workspaces.ts'
import type { McpTool } from '../mcpServer.ts'
import { recordGetTool } from './recordGet.ts'
import { recordHistoryTool } from './recordHistory.ts'
import { recordsListTool } from './recordsList.ts'
import { typeDescribeTool } from './typeDescribe.ts'
import { typesListTool } from './typesList.ts'
import { workspacesListTool } from './workspacesList.ts'

/** The services the shipped tools call. The same ones REST and the UI use. */
export interface ShippedToolServices {
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
  readonly registry: RecordTypeRegistry
  readonly records: Pick<RecordService, 'get' | 'list' | 'listOwnerCandidates' | 'listRevisions'>
  readonly links: Pick<LinkService, 'listForRecord'>
}

/**
 * Every tool `/mcp` offers. Add a new tool here.
 * TODO(LIT-32): `search`, once full-text search exists. Until then
 * `records_list` finds a record by part of its title.
 */
export function shippedMcpTools(services: ShippedToolServices): readonly McpTool[] {
  return [
    workspacesListTool(services.workspaces),
    typesListTool(services.registry),
    typeDescribeTool(services.registry),
    recordsListTool(services.registry, services.records),
    recordGetTool(services.records, services.links),
    recordHistoryTool(services.records),
  ]
}
