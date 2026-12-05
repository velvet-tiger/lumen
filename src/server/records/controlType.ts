import { z } from 'zod'

import { contractingEntityKeysSchema } from './contractingEntityKeys.ts'
import { MULTILINE } from './fieldWidgets.ts'
import { APPLIES_TO_FIELD } from './frameworkType.ts'
import { OBLIGATION_RECORD_TYPE } from './obligationType.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { multilineText } from './textRules.ts'

/**
 * Control: what we do about one or more Obligations, with an owner (decision
 * 122, compliance design §4.3). It links to each obligation it addresses,
 * and to the Page, System or Vendor that carries it out.
 *
 * Each control sets its own warning window before its evidence runs out
 * (decision 126) and its own review interval (decision 127). "Evidence every"
 * shortens how long evidence counts for this control (§7.2).
 */

export const CONTROL_RECORD_TYPE = 'control'
export const CONTROL_IN_PLACE_STATUS = 'in_place'
export const CONTROL_NEEDS_WORK_STATUS = 'needs_work'
export const CONTROL_RETIRED_STATUS = 'retired'

/** The link a Control makes to each Obligation it addresses. */
export const ADDRESSES_LINK_KIND = 'addresses'

export const CONTROL_EVIDENCE_EVERY_FIELD = 'evidenceEveryMonths'
export const CONTROL_WARN_BEFORE_FIELD = 'warnBeforeDays'
export const CONTROL_REVIEW_EVERY_FIELD = 'reviewEveryMonths'

/** The warning window when a control sets none (decision 126). */
export const CONTROL_WARN_BEFORE_DAYS_DEFAULT = 60

const LONG_TEXT_MAX_CHARACTERS = 4_000
const WARN_BEFORE_DAYS_MAX = 365
const REVIEW_EVERY_MONTHS_MAX = 60
/** Ten years: a longer gap between pieces of evidence is a typing mistake. */
const EVIDENCE_EVERY_MONTHS_MAX = 120

const controlFieldsSchema = z
  .object({
    [APPLIES_TO_FIELD]: contractingEntityKeysSchema({
      title: 'Applies to',
      description: 'The legal entities this control serves. Choose each one it does.',
    }),
    howWeCheck: multilineText(z.string().trim().min(1).max(LONG_TEXT_MAX_CHARACTERS))
      .optional()
      .meta({ title: 'How we check', description: 'How we know the control works.', ...MULTILINE }),
    [CONTROL_EVIDENCE_EVERY_FIELD]: z
      .number()
      .int()
      .min(1)
      .max(EVIDENCE_EVERY_MONTHS_MAX)
      .optional()
      .meta({ title: 'Evidence every (months)', description: 'How often fresh evidence is needed. Evidence older than this stops counting for this control.' }),
    [CONTROL_WARN_BEFORE_FIELD]: z
      .number()
      .int()
      .min(1)
      .max(WARN_BEFORE_DAYS_MAX)
      .optional()
      .meta({
        title: 'Warn before (days)',
        description: `How many days before its evidence runs out the control shows as expiring soon. Left out: ${CONTROL_WARN_BEFORE_DAYS_DEFAULT}.`,
      }),
    [CONTROL_REVIEW_EVERY_FIELD]: z
      .number()
      .int()
      .min(1)
      .max(REVIEW_EVERY_MONTHS_MAX)
      .optional()
      .meta({ title: 'Review every (months)', description: 'How often the control itself is reviewed. Left out: 12.' }),
  })
  .strict()

export const CONTROL_TYPE: RecordTypeDefinition = {
  name: CONTROL_RECORD_TYPE,
  description:
    'Something we do to meet one or more Obligations, with an owner, how we check it works, and how often it needs fresh evidence. Links to its Obligations with "Addresses" and to what carries it out with "Implemented by".',
  fields: controlFieldsSchema,
  statuses: ['planned', CONTROL_IN_PLACE_STATUS, CONTROL_NEEDS_WORK_STATUS, CONTROL_RETIRED_STATUS],
  // The type's default; a control's own "review every" wins (decision 127).
  reviewIntervalMonths: 12,
  reviewIntervalField: CONTROL_REVIEW_EVERY_FIELD,
  hasClassification: false,
  ownerRequired: true,
  links: [
    { kind: ADDRESSES_LINK_KIND, targetType: OBLIGATION_RECORD_TYPE, label: 'Addresses', inverseLabel: 'Controls' },
    { kind: 'implemented_by', targetType: 'page', label: 'Implemented by', inverseLabel: 'Implements controls' },
    { kind: 'implemented_by', targetType: 'system', label: 'Implemented by', inverseLabel: 'Implements controls' },
    { kind: 'implemented_by', targetType: 'vendor', label: 'Implemented by', inverseLabel: 'Implements controls' },
  ],
  listColumns: [APPLIES_TO_FIELD],
  hiddenStatuses: [CONTROL_RETIRED_STATUS],
}
