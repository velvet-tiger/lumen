import { z } from 'zod'

import { CONTROL_RECORD_TYPE } from './controlType.ts'
import { fieldSort } from './recordSorts.ts'
import { addDays } from './reviewDate.ts'
import type { RecordIssue } from './recordRules.ts'
import type { RecordTypeDefinition, RecordUnderCheck } from './recordTypes.ts'
import { storableDateSchema } from './textRules.ts'
import { webAddressSchema } from './webAddress.ts'

/**
 * Evidence: proof that a Control works, with the date it was collected and
 * the last date it counts (decision 122, compliance design §4.4).
 *
 * The expiry is its own required field, apart from the review date
 * (decision 124): the review date can be cleared and moves when a record is
 * marked reviewed, and neither may change whether old evidence counts. The
 * coverage view reads `expiresOn` only. "Expired" is worked out from the
 * date, never a status.
 *
 * Evidence never holds secrets, credentials or data the instance keeps out
 * of Lumen, in the body or in a file. Until the content guardrails (VEL-548)
 * and the virus scan (VEL-574) exist, the type's description says so.
 * TODO(VEL-539): the needs-attention view shows evidence whose expiry is past
 * or within the warning window of the controls it supports.
 */

export const EVIDENCE_RECORD_TYPE = 'evidence'
export const EVIDENCE_CURRENT_STATUS = 'current'
export const EVIDENCE_SUPERSEDED_STATUS = 'superseded'
export const EVIDENCE_KINDS = ['document', 'report', 'export', 'screenshot', 'certificate', 'test_result', 'attestation'] as const

/** The link Evidence makes to each Control it supports. */
export const SUPPORTS_LINK_KIND = 'supports'

export const EVIDENCE_COLLECTED_ON_FIELD = 'collectedOn'
export const EVIDENCE_EXPIRES_ON_FIELD = 'expiresOn'

const ADDRESS_MAX_CHARACTERS = 2_000

/** How far past the UTC date a collection date may be: one day, for time zones ahead of UTC. */
const COLLECTED_ON_SLACK_DAYS = 1

const evidenceFieldsSchema = z
  .object({
    kind: z.enum(EVIDENCE_KINDS).optional().meta({ title: 'Kind' }),
    [EVIDENCE_COLLECTED_ON_FIELD]: storableDateSchema.meta({ title: 'Collected on', description: 'The date the evidence was produced. Not in the future.' }),
    [EVIDENCE_EXPIRES_ON_FIELD]: storableDateSchema.meta({
      title: 'Expires on',
      description: 'The last date it counts as proof. For a certificate, its own expiry. Otherwise the date it goes stale.',
    }),
    periodStart: storableDateSchema.optional().meta({ title: 'Period: start', description: 'The start of the period it covers, if it covers one.' }),
    periodEnd: storableDateSchema.optional().meta({ title: 'Period: end' }),
    sourceUrl: webAddressSchema(ADDRESS_MAX_CHARACTERS).optional().meta({ title: 'Source address', description: 'Where the original lives, when it is not attached.' }),
  })
  .strict()
  .superRefine((fields, context) => {
    // Dates are YYYY-MM-DD, so comparing them as text compares them as dates.
    if (fields.expiresOn < fields.collectedOn) {
      context.addIssue({ code: 'custom', path: [EVIDENCE_EXPIRES_ON_FIELD], message: 'The expiry cannot be before the collection date', input: fields.expiresOn })
    }

    if (fields.periodStart !== undefined && fields.periodEnd !== undefined && fields.periodEnd < fields.periodStart) {
      context.addIssue({ code: 'custom', path: ['periodEnd'], message: 'The end cannot be before the start', input: fields.periodEnd })
    }
  })

/**
 * Evidence cannot have been collected after today. `today` is the UTC date,
 * and Lumen has no time zone setting, so a person east of UTC is a day ahead
 * of it for part of each day. One day of slack lets them record today's
 * evidence in their morning. Pure.
 */
function evidenceIssues(record: RecordUnderCheck, today: string): readonly RecordIssue[] {
  const collectedOn = record.fields[EVIDENCE_COLLECTED_ON_FIELD]

  if (typeof collectedOn === 'string' && collectedOn > addDays(today, COLLECTED_ON_SLACK_DAYS)) {
    return [{ path: `fields.${EVIDENCE_COLLECTED_ON_FIELD}`, message: 'The collection date cannot be in the future' }]
  }

  return []
}

export const EVIDENCE_TYPE: RecordTypeDefinition = {
  name: EVIDENCE_RECORD_TYPE,
  description:
    'Proof that a Control works, such as a report or an export, with when it was collected and when it stops counting. Links to its Controls with "Supports". Never holds secrets, credentials or data this instance keeps out of Lumen.',
  fields: evidenceFieldsSchema,
  statuses: [EVIDENCE_CURRENT_STATUS, EVIDENCE_SUPERSEDED_STATUS],
  // The review date is not the expiry (decision 124).
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: true,
  links: [
    { kind: SUPPORTS_LINK_KIND, targetType: CONTROL_RECORD_TYPE, label: 'Supports', inverseLabel: 'Evidence' },
    { kind: 'taken_from', targetType: 'system', label: 'Taken from', inverseLabel: 'Evidence' },
    { kind: 'taken_from', targetType: 'vendor', label: 'Taken from', inverseLabel: 'Evidence' },
    { kind: 'taken_from', targetType: 'page', label: 'Taken from', inverseLabel: 'Evidence' },
  ],
  sortableDateFields: [EVIDENCE_EXPIRES_ON_FIELD, EVIDENCE_COLLECTED_ON_FIELD],
  defaultSort: fieldSort(EVIDENCE_EXPIRES_ON_FIELD),
  listColumns: [EVIDENCE_COLLECTED_ON_FIELD, EVIDENCE_EXPIRES_ON_FIELD],
  hiddenStatuses: [EVIDENCE_SUPERSEDED_STATUS],
  checkRecord: evidenceIssues,
}
