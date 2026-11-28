import { z } from 'zod'

import { PERSON_RECORD_TYPE } from './recordTypes.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'

/**
 * Person: one of our internal people (plan §5.3). A placeholder with the two
 * required fields only, so records can have owners. The full type, with
 * title, team, manager, employment and the rest, is LIT-31.
 *
 * The person's name is the record's title, so it is not a field.
 *
 * Never add HR data here: no pay, leave, performance, health, home address
 * or emergency contacts. Those belong in Xero.
 */

const personFieldsSchema = z
  .object({
    email: z.email({ error: 'Enter a work email address' }).max(320).meta({ title: 'Work email' }),
  })
  .strict()

export const PERSON_TYPE: RecordTypeDefinition = {
  name: PERSON_RECORD_TYPE,
  fields: personFieldsSchema,
  statuses: ['active', 'left'],
  // A proposal, to confirm in LIT-31: once a year is enough to catch a
  // change of email or someone who has left.
  reviewIntervalMonths: 12,
  hasClassification: false,
  // Every owner is a Person, so a Person needing an owner would need one to
  // exist first.
  ownerRequired: false,
  // Declared only: links are built in LIT-22.
  links: [{ kind: 'works_on', targetType: 'project' }],
}
