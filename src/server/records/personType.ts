import { z } from 'zod'

import { PERSON_PICKER } from './fieldWidgets.ts'
import { PERSON_RECORD_TYPE } from './recordTypes.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { storableDateSchema } from './textRules.ts'

/**
 * Person: one of our internal people (plan §5.3). The name is the record's
 * title, so it is not a field.
 *
 * Persons live in the Company workspace (plan §3). Every workspace can name
 * one as an owner, and a Person's full record is read by Company members
 * only. The rules that need the database live in `services/records.ts`.
 *
 * Never add HR data here: no pay, leave, performance, health, home address
 * or emergency contacts. The schema is strict, so such a field is refused.
 */

/** The workspace that holds every Person record (plan §3, §5.3). Matched by slug, as `make seed` creates it. */
export const PERSON_DIRECTORY_SLUG = 'company'

export const EMPLOYMENT_TYPES = ['employee', 'contractor', 'advisor'] as const

/** The most things a Person can be asked about. Replaced by the capabilities taxonomy (LIT-23). */
export const PERSON_CAPABILITIES_MAX_ITEMS = 20

const TEXT_MAX_CHARACTERS = 200
const SHORT_TEXT_MAX_CHARACTERS = 100
const ADDRESS_MAX_CHARACTERS = 320

/**
 * IANA time zone names: parts that each start with a capital letter, such as
 * `Australia/Sydney`, `UTC` or `Etc/GMT+10`. Intl also accepts offsets such as
 * `+10:00` and names in any letter case, which would be stored as typed.
 * Matching the name Intl gives back is no test either: some Node versions give
 * back old names, such as `Asia/Calcutta` for `Asia/Kolkata`.
 */
const TIME_ZONE_NAME = /^[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z][A-Za-z0-9_+-]*)*$/u

/** True for a time zone name in IANA form that the server knows, such as `Australia/Sydney`. */
export function isTimeZoneName(value: string): boolean {
  if (!TIME_ZONE_NAME.test(value)) {
    return false
  }

  try {
    new Intl.DateTimeFormat('en-AU', { timeZone: value })
    return true
  } catch (error: unknown) {
    if (error instanceof RangeError) {
      return false
    }

    throw error
  }
}

const personFieldsSchema = z
  .object({
    // A platform account is matched to a Person by this address (plan §5.3). Lower case, so it matches the address Better Auth stores.
    email: z
      .email({ error: 'Enter a work email address' })
      .max(ADDRESS_MAX_CHARACTERS)
      .toLowerCase()
      .meta({ title: 'Work email' }),
    // The record's title is the person's name, so this one is labelled apart from it.
    title: z.string().trim().max(TEXT_MAX_CHARACTERS).optional().meta({ title: 'Job title' }),
    team: z.string().trim().max(SHORT_TEXT_MAX_CHARACTERS).optional().meta({ title: 'Team' }),
    capabilities: z
      .array(z.string().trim().min(1).max(SHORT_TEXT_MAX_CHARACTERS))
      .max(PERSON_CAPABILITIES_MAX_ITEMS)
      .optional()
      .meta({ title: 'Capabilities', description: 'What they can be asked about.' }),
    manager: z
      .string()
      .min(1)
      .max(SHORT_TEXT_MAX_CHARACTERS)
      .optional()
      .meta({ title: 'Manager', description: 'A current Person in the Company workspace.', ...PERSON_PICKER }),
    employment: z.enum(EMPLOYMENT_TYPES).optional().meta({ title: 'Employment' }),
    startDate: storableDateSchema.optional().meta({ title: 'Start date' }),
    endDate: storableDateSchema.optional().meta({ title: 'End date' }),
    location: z
      .string()
      .trim()
      .max(TEXT_MAX_CHARACTERS)
      .optional()
      .meta({ title: 'Location', description: 'The office or city they work from. Never a home address.' }),
    timezone: z
      .string()
      .max(SHORT_TEXT_MAX_CHARACTERS)
      .refine(isTimeZoneName, { message: 'Use a time zone name such as Australia/Sydney' })
      .optional()
      .meta({ title: 'Time zone' }),
  })
  .strict()
  .superRefine((fields, context) => {
    // Dates are YYYY-MM-DD, so comparing them as text compares them as dates.
    if (fields.startDate !== undefined && fields.endDate !== undefined && fields.endDate < fields.startDate) {
      context.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date cannot be before the start date', input: fields.endDate })
    }
  })

export const PERSON_TYPE: RecordTypeDefinition = {
  name: PERSON_RECORD_TYPE,
  fields: personFieldsSchema,
  statuses: ['active', 'left'],
  // A proposal, still to confirm: once a year is enough to catch a change of email or someone who has left.
  reviewIntervalMonths: 12,
  // Plan §10: People records are personal information, so every Person carries that classification.
  hasClassification: true,
  fixedClassification: 'personal_information',
  // Every owner is a Person, so a Person needing an owner would need one to exist first.
  ownerRequired: false,
  // The manager stays in the typed fields for now (decision 24). Moving it to a link is a follow-up.
  links: [{ kind: 'works_on', targetType: 'project', label: 'Works on', inverseLabel: 'People on it' }],
}
