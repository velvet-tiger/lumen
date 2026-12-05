import { z } from 'zod'

import { contractingEntityKeysSchema } from './contractingEntityKeys.ts'
import { MULTILINE } from './fieldWidgets.ts'
import { APPLIES_TO_FIELD, FRAMEWORK_RECORD_TYPE } from './frameworkType.ts'
import type { RecordIssue } from './recordRules.ts'
import type { RecordTypeDefinition, RecordUnderCheck } from './recordTypes.ts'
import { multilineText, visibleText } from './textRules.ts'
import { webAddressSchema } from './webAddress.ts'

/**
 * Obligation: one thing a Framework requires, and why it applies (decision
 * 122, compliance design §4.2). It holds the framework's own number, a short
 * title and the organisation's own wording, never a copyright standard's
 * text. An obligation that binds several contracting entities is one record
 * that lists them (decision 123).
 *
 * It is expected to have exactly one "Part of" link to a Framework. A link
 * can only be made once the record exists, so create does not check it, as
 * for a System's Projects (decision 47).
 * TODO(VEL-539): the needs-attention view shows an Obligation with no
 * Framework as a gap.
 *
 * `group` is free text. The coverage view groups by it after trimming and
 * ignoring case.
 */

export const OBLIGATION_RECORD_TYPE = 'obligation'
export const OBLIGATION_NOT_APPLICABLE_STATUS = 'not_applicable'
export const OBLIGATION_APPLIES_STATUS = 'applies'
export const OBLIGATION_STATUSES = ['under_assessment', OBLIGATION_APPLIES_STATUS, OBLIGATION_NOT_APPLICABLE_STATUS] as const

/** The link an Obligation makes to its Framework. */
export const PART_OF_LINK_KIND = 'part_of'

export const APPLICABILITY_REASON_FIELD = 'applicabilityReason'

const REFERENCE_MAX_CHARACTERS = 100
const TEXT_MAX_CHARACTERS = 200
const LONG_TEXT_MAX_CHARACTERS = 4_000
const ADDRESS_MAX_CHARACTERS = 2_000

const obligationFieldsSchema = z
  .object({
    reference: visibleText(z.string().trim().min(1).max(REFERENCE_MAX_CHARACTERS))
      .optional()
      .meta({ title: 'Reference', description: 'The framework’s own number, such as "APP 8" or "A.5.19".' }),
    group: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS))
      .optional()
      .meta({ title: 'Group', description: 'The heading it sits under in the framework. The coverage view groups by it.' }),
    [APPLIES_TO_FIELD]: contractingEntityKeysSchema({
      title: 'Applies to',
      description: 'The legal entities this obligation binds. Choose each one it does.',
    }),
    [APPLICABILITY_REASON_FIELD]: multilineText(z.string().trim().min(1).max(LONG_TEXT_MAX_CHARACTERS))
      .optional()
      .meta({
        title: 'Applicability reason',
        description: 'Why it applies, or why not. Required when it does not apply. Also say why a contracting entity is left out.',
        ...MULTILINE,
      }),
    sourceUrl: webAddressSchema(ADDRESS_MAX_CHARACTERS).optional().meta({ title: 'Source address', description: 'The source or its guidance.' }),
  })
  .strict()

/** An obligation that does not apply must say why (decision 129). Pure. */
function obligationIssues(record: RecordUnderCheck): readonly RecordIssue[] {
  if (record.status === OBLIGATION_NOT_APPLICABLE_STATUS && record.fields[APPLICABILITY_REASON_FIELD] === undefined) {
    return [{ path: `fields.${APPLICABILITY_REASON_FIELD}`, message: 'Say why it does not apply' }]
  }

  return []
}

export const OBLIGATION_TYPE: RecordTypeDefinition = {
  name: OBLIGATION_RECORD_TYPE,
  description:
    'One requirement of a Framework, by its number and short title in our own words, with which contracting entities it binds and why it applies or not. Never a copyright standard’s text. Links to its Framework with "Part of".',
  fields: obligationFieldsSchema,
  statuses: OBLIGATION_STATUSES,
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: true,
  links: [{ kind: PART_OF_LINK_KIND, targetType: FRAMEWORK_RECORD_TYPE, label: 'Part of', inverseLabel: 'Obligations' }],
  listColumns: ['reference', 'group', APPLIES_TO_FIELD],
  checkRecord: obligationIssues,
}
