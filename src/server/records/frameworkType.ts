import { z } from 'zod'

import { contractingEntityKeysSchema } from './contractingEntityKeys.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { storableDateSchema, visibleText } from './textRules.ts'
import { webAddressSchema } from './webAddress.ts'

/**
 * Framework: a law, standard or set of rules an organisation measures itself
 * against (decision 122, compliance design §4.1). Core ships no Framework
 * records and names no law or standard: each instance creates its own.
 *
 * The title is the framework's name. The body says why it applies and its
 * scope, in the organisation's own words. Obligations link to it with
 * "Part of", so it declares no links of its own. Its coverage view starts
 * here (`services/coverage.ts`).
 */

export const FRAMEWORK_RECORD_TYPE = 'framework'
export const FRAMEWORK_KINDS = ['law', 'standard', 'contract', 'internal'] as const

/** A retired framework has no coverage view. */
export const FRAMEWORK_RETIRED_STATUS = 'retired'

/** The field that lists the contracting entities a compliance record binds (ADR-0025). Framework, Obligation and Control share the key. */
export const APPLIES_TO_FIELD = 'appliesTo'

const TEXT_MAX_CHARACTERS = 200
const ADDRESS_MAX_CHARACTERS = 2_000

const frameworkFieldsSchema = z
  .object({
    kind: z.enum(FRAMEWORK_KINDS).meta({ title: 'Kind' }),
    [APPLIES_TO_FIELD]: contractingEntityKeysSchema({
      title: 'Applies to',
      description: 'The legal entities this framework binds. Choose each one it does.',
    }),
    edition: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)).optional().meta({ title: 'Edition', description: 'Such as "2022".' }),
    issuingBody: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)).optional().meta({ title: 'Issuing body' }),
    sourceUrl: webAddressSchema(ADDRESS_MAX_CHARACTERS).optional().meta({ title: 'Source address', description: 'Where the framework is published.' }),
    targetDate: storableDateSchema
      .optional()
      .meta({ title: 'Target date', description: 'The date we aim to be ready by, such as a certification audit.' }),
  })
  .strict()

export const FRAMEWORK_TYPE: RecordTypeDefinition = {
  name: FRAMEWORK_RECORD_TYPE,
  description:
    'A law, standard, contract or internal rule set we measure ourselves against, and which contracting entities it binds. Its obligations link to it. Not one requirement: that is an Obligation.',
  fields: frameworkFieldsSchema,
  statuses: ['considering', 'in_scope', FRAMEWORK_RETIRED_STATUS],
  reviewIntervalMonths: 12,
  // Classification describes the data a record handles, which does not fit a framework (compliance design §3).
  hasClassification: false,
  ownerRequired: true,
  links: [],
  sortableDateFields: ['targetDate'],
  listColumns: ['kind', APPLIES_TO_FIELD, 'targetDate'],
  hiddenStatuses: [FRAMEWORK_RETIRED_STATUS],
}
