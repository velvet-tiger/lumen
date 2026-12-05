import type { ContractingEntityService } from '../../services/contractingEntities.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD } from '../../records/fieldWidgets.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `contracting_entities_list`: the organisation's contracting entities
 * (VEL-601, ADR-0025), the values a field marked with the contracting entity
 * hint takes. Global: the list belongs to no workspace. A read, so it records
 * no audit entry.
 */

const CONTRACTING_ENTITIES_LIST_TOOL = 'contracting_entities_list'

export function contractingEntitiesListTool(contractingEntities: Pick<ContractingEntityService, 'list'>): McpTool {
  return defineMcpTool({
    name: CONTRACTING_ENTITIES_LIST_TOOL,
    scope: 'global',
    title: 'List contracting entities',
    description: `Lists the legal entities a record can name, such as who holds a vendor's contract: key, name, and whether it is archived. A field marked ${CONTRACTING_ENTITY_PICKER_KEYWORD} takes keys from here. A key new to a record must name an entry that is not archived.`,
    inputShape: {},
    readOnly: true,
    run: async ({ caller }) => {
      const listed = await contractingEntities.list(caller, { includeArchived: true })

      if (listed.kind === 'refused') {
        return { kind: 'refused', message: listed.refusal }
      }

      return {
        kind: 'ok',
        value: { contracting_entities: listed.value.map(({ key, name, archived }) => ({ key, name, archived })) },
      }
    },
  })
}
