import { listRecordTypes } from '../../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `types_list`: every record type, what it is for, its statuses and the links
 * it makes. Types are declared in code and are the same in every workspace,
 * so the tool is global. The description is built from the registry, so an
 * agent can choose a type from the tool list alone.
 */

const TYPES_LIST_TOOL = 'types_list'

export function typesListTool(registry: RecordTypeRegistry): McpTool {
  const summaries = listRecordTypes(registry)
  const whatEachIs = summaries.map((type) => `${type.name}: ${type.description}`).join(' ')

  return defineMcpTool({
    name: TYPES_LIST_TOOL,
    scope: 'global',
    title: 'List record types',
    description: `Lists the record types with their statuses and the links each makes. What each type is for: ${whatEachIs} Next: type_describe for a type's fields, or records_list to find records of a type.`,
    inputShape: {},
    readOnly: true,
    run: () =>
      Promise.resolve({
        kind: 'ok',
        value: {
          types: summaries.map((type) => ({
            // The description is in the tool's own description, so the answer leaves it out.
            name: type.name,
            statuses: type.statuses,
            links: type.links.map((link) => ({ kind: link.kind, to: link.targetType, label: link.label, ...(link.single === true ? { single: true } : {}) })),
          })),
        },
      }),
  })
}
