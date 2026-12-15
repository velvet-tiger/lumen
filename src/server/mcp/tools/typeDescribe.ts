import { CLASSIFICATIONS } from '../../records/classification.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD, PERSON_PICKER_KEYWORD } from '../../records/fieldWidgets.ts'
import { fieldSort, RECORD_SORTS } from '../../records/recordSorts.ts'
import { describeRecordType } from '../../records/recordTypes.ts'
import type { RecordTypeDescription, RecordTypeRegistry } from '../../records/recordTypes.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { recordTypeArgument, typeNames } from './recordAnswers.ts'

/**
 * `type_describe`: one type in full. Its fields as JSON Schema, its statuses
 * and which of them a list hides or only editors see, its links both ways,
 * the orders its list takes, and its envelope rules. Global, like
 * `types_list`.
 */

const TYPE_DESCRIBE_TOOL = 'type_describe'

/** The classification rule: none, one every record carries, or a choice from the scale. */
function classificationAnswer(described: RecordTypeDescription) {
  if (!described.hasClassification) {
    return null
  }

  return described.fixedClassification === null ? { choose_from: CLASSIFICATIONS } : { fixed: described.fixedClassification }
}

/**
 * A JSON Schema node without what an agent does not need: `$schema`, and the
 * long `pattern` Zod puts beside `format: "date"`, which says the same. Pure.
 */
function withoutNoise(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutNoise)
  }

  if (typeof node !== 'object' || node === null) {
    return node
  }

  const entries = Object.entries(node)
  const isDate = entries.some(([key, value]) => key === 'format' && value === 'date')

  return Object.fromEntries(entries.filter(([key]) => key !== '$schema' && !(isDate && key === 'pattern')).map(([key, value]) => [key, withoutNoise(value)]))
}

/** Links other types declare to this one, as this type's records show them. */
function linkedFrom(registry: RecordTypeRegistry, name: string) {
  return registry.types.flatMap((source) =>
    source.links.filter((link) => link.targetType === name).map((link) => ({ kind: link.kind, from: source.name, label: link.inverseLabel })),
  )
}

export function typeDescribeTool(registry: RecordTypeRegistry): McpTool {
  return defineMcpTool({
    name: TYPE_DESCRIBE_TOOL,
    scope: 'global',
    title: 'Describe a record type',
    description: `Describes one record type (${typeNames(registry)}): its fields as JSON Schema, statuses, which statuses a list hides and which only editors see, owner and classification rules, the links it makes (a link marked single is made at most once) and receives, and the sorts its list takes. A field marked ${PERSON_PICKER_KEYWORD} holds the record id of a current Person in the same workspace. A field or list item marked ${CONTRACTING_ENTITY_PICKER_KEYWORD} holds a key from contracting_entities_list. Next: records_list to find records of the type.`,
    inputShape: { type: recordTypeArgument(registry).describe('The record type. types_list says what each is for.') },
    readOnly: true,
    run: (_context, args) => {
      const described = describeRecordType(registry, args.type)

      // The argument's enum holds the registry's names, so only a bug gets here.
      if (described === null) {
        throw new Error(`type_describe: the registry has no type "${args.type}"`)
      }

      return Promise.resolve({
        kind: 'ok',
        value: {
          name: described.name,
          description: described.description,
          statuses: described.statuses,
          hidden_statuses: described.hiddenStatuses,
          editor_only_statuses: described.editorOnlyStatuses,
          owner_required: described.ownerRequired,
          classification: classificationAnswer(described),
          review_interval_months: described.reviewIntervalMonths,
          // A field that holds a record's own interval, used in place of review_interval_months when set (decision 127).
          review_interval_field: described.reviewIntervalField,
          body_required: described.bodyRequired,
          sorts: [...RECORD_SORTS, ...described.sortableDateFields.map(fieldSort)],
          default_sort: described.defaultSort,
          list_columns: described.listColumns,
          links: described.links.map((link) => ({ kind: link.kind, to: link.targetType, label: link.label, ...(link.single === true ? { single: true } : {}) })),
          linked_from: linkedFrom(registry, described.name),
          fields: withoutNoise(described.fieldsSchema),
        },
      })
    },
  })
}
