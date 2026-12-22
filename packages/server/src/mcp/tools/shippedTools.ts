import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { AttachmentService } from '../../services/attachments.ts'
import type { ContractingEntityService } from '../../services/contractingEntities.ts'
import type { CoverageService } from '../../services/coverage.ts'
import type { ExternalRefService } from '../../services/externalRefs.ts'
import type { LinkService } from '../../services/links.ts'
import type { RecordService } from '../../services/records.ts'
import type { SearchService } from '../../services/search.ts'
import type { WorkspaceService } from '../../services/workspaces.ts'
import { lumenGuide } from '../lumenGuideText.ts'
import type { McpTool } from '../mcpServer.ts'
import { contractingEntitiesListTool } from './contractingEntitiesList.ts'
import { externalRefAddTool } from './externalRefAdd.ts'
import { externalRefRemoveTool } from './externalRefRemove.ts'
import { frameworkCoverageTool } from './frameworkCoverage.ts'
import { lumenGuideTool } from './lumenGuide.ts'
import { linkCreateTool } from './linkCreate.ts'
import { linkDeleteTool } from './linkDelete.ts'
import { recordArchiveTool } from './recordArchive.ts'
import { recordCreateTool } from './recordCreate.ts'
import { recordGetTool } from './recordGet.ts'
import { recordHistoryTool } from './recordHistory.ts'
import { recordLinkHistoryTool } from './recordLinkHistory.ts'
import { recordsListTool } from './recordsList.ts'
import { recordUpdateTool } from './recordUpdate.ts'
import { searchTool } from './search.ts'
import { typeDescribeTool } from './typeDescribe.ts'
import { typesListTool } from './typesList.ts'
import { workspacesListTool } from './workspacesList.ts'

/** The services the shipped tools call. The same ones REST and the UI use. */
export interface ShippedToolServices {
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
  readonly registry: RecordTypeRegistry
  readonly records: Pick<RecordService, 'get' | 'list' | 'ownerNames' | 'listRevisions' | 'createIdempotent' | 'update' | 'archive'>
  readonly links: Pick<LinkService, 'listForRecord' | 'create' | 'remove' | 'listChanges'>
  readonly coverage: Pick<CoverageService, 'forFramework'>
  readonly search: Pick<SearchService, 'search'>
  readonly attachments: Pick<AttachmentService, 'list'>
  readonly contractingEntities: Pick<ContractingEntityService, 'list'>
  readonly externalRefs: Pick<ExternalRefService, 'list' | 'add' | 'remove'>
}

/** Every tool `/mcp` offers. Add a new tool here. */
export function shippedMcpTools(services: ShippedToolServices): readonly McpTool[] {
  // The reference write tools answer a stale change with the record, so they read it the way record_get does.
  const referenceAnswers = { records: services.records, links: services.links }

  const { providers } = services.registry

  return [
    workspacesListTool(services.workspaces),
    lumenGuideTool(lumenGuide(providers)),
    typesListTool(services.registry),
    typeDescribeTool(services.registry),
    contractingEntitiesListTool(services.contractingEntities),
    recordsListTool(services.registry, services.records),
    recordGetTool(services.records, services.links, services.attachments, services.externalRefs, providers),
    recordHistoryTool(services.records),
    recordLinkHistoryTool(services.links),
    frameworkCoverageTool(services.coverage),
    searchTool(services.registry, services.search, services.workspaces),
    // Write tools (VEL-545). Each is not read-only, so each call counts against the write limit (VEL-549).
    recordCreateTool(services.registry, services.records, services.links),
    recordUpdateTool(services.records, services.links),
    recordArchiveTool(services.records, services.links),
    linkCreateTool(services.links),
    linkDeleteTool(services.links),
    externalRefAddTool(services.externalRefs, referenceAnswers, providers),
    externalRefRemoveTool(services.externalRefs, referenceAnswers),
  ]
}
