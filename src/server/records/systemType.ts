import { z } from 'zod'

import { MULTILINE, PERSON_PICKER } from './fieldWidgets.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { storableDateSchema } from './textRules.ts'

/**
 * System: something we build and deploy for a Project (plan §5.3), such as
 * `ravana-server`, the Literad back office, the Adva connector or Lumen. The
 * name is the record's title, so it is not a field. What data the system
 * holds is the record's classification, on the shared scale (plan §5.6).
 * An owner is required: the systems list is the ISO 27001 A.5.9 asset
 * register.
 *
 * Fields are flat, not grouped into objects, because the generic form shows
 * top-level fields and lists of rows only. Their titles say which group
 * each belongs to.
 *
 * The plan requires each System to belong to one or more Projects. That is
 * a "Belongs to" link, and a link can only be made once the record exists,
 * so it is not enforced on create (decision 47).
 * TODO(LIT-33): the needs-attention view shows a System with no "Belongs to"
 * link as a gap.
 *
 * The hosting provider is a "Hosted on" link to a Vendor, with the
 * environment in the link's note (decision 48), so it is not a field.
 *
 * `accessMethod` names how access is granted, never a credential. Nothing
 * can tell a pasted secret from ordinary text reliably, so the field's
 * description says so and no check is made.
 */

export const SYSTEM_KINDS = ['service', 'web_app', 'worker', 'database', 'integration', 'library'] as const
export const SYSTEM_ENVIRONMENTS = ['prod', 'staging', 'dev'] as const

/** The field a restore test date is kept in, which the list may sort on. */
export const SYSTEM_RESTORE_TESTED_FIELD = 'lastRestoreTestedOn'

const TEXT_MAX_CHARACTERS = 200
const LONG_TEXT_MAX_CHARACTERS = 4_000
const ADDRESS_MAX_CHARACTERS = 2_000
/** Enough for every language, framework and major library a system names. */
export const SYSTEM_STACK_MAX = 50
/** Enough for each environment in each region a system runs in. */
export const SYSTEM_LOCATIONS_MAX = 20

const webAddressSchema = z
  .url({ protocol: /^https?$/u, error: 'Use a web address that starts with https:// or http://' })
  .max(ADDRESS_MAX_CHARACTERS)

const locationSchema = z
  .object({
    environment: z.enum(SYSTEM_ENVIRONMENTS).meta({ title: 'Environment' }),
    region: z.string().trim().max(TEXT_MAX_CHARACTERS).optional().meta({ title: 'Region' }),
    url: webAddressSchema.optional().meta({ title: 'Address' }),
    repositoryUrl: webAddressSchema.optional().meta({ title: 'Repository' }),
  })
  .strict()

const systemFieldsSchema = z
  .object({
    kind: z.enum(SYSTEM_KINDS).optional().meta({ title: 'Kind' }),
    stack: z
      .array(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS))
      .max(SYSTEM_STACK_MAX)
      .optional()
      .meta({ title: 'Stack', description: 'Languages and frameworks.' }),
    locations: z
      .array(locationSchema)
      .max(SYSTEM_LOCATIONS_MAX)
      .optional()
      .meta({
        title: 'Locations',
        description: 'Where each environment runs. The hosting provider is a "Hosted on" link to a Vendor, with the environment in the link’s note.',
      }),
    personalInformation: z
      .string()
      .trim()
      .max(LONG_TEXT_MAX_CHARACTERS)
      .optional()
      .meta({ title: 'Data: personal information held', description: 'What kinds of personal information it holds, if any. Needed for APP 11.', ...MULTILINE }),
    retentionRule: z.string().trim().max(LONG_TEXT_MAX_CHARACTERS).optional().meta({ title: 'Data: retention rule', ...MULTILINE }),
    accessGrantor: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .meta({ title: 'Access: who grants it', description: 'A current Person in the Company workspace.', ...PERSON_PICKER }),
    accessMethod: z
      .string()
      .trim()
      .max(ADDRESS_MAX_CHARACTERS)
      .optional()
      .meta({ title: 'Access: how it is granted', description: 'Such as "Google group X". Never credentials.', ...MULTILINE }),
    backupLocation: z.string().trim().max(TEXT_MAX_CHARACTERS).optional().meta({ title: 'Backups: where' }),
    backupFrequency: z.string().trim().max(TEXT_MAX_CHARACTERS).optional().meta({ title: 'Backups: how often' }),
    lastRestoreTestedOn: storableDateSchema.optional().meta({ title: 'Backups: restore last tested' }),
  })
  .strict()

export const SYSTEM_TYPE: RecordTypeDefinition = {
  name: 'system',
  fields: systemFieldsSchema,
  statuses: ['planned', 'building', 'live', 'deprecated', 'retired'],
  // A yearly check that the asset register entry is still right. A proposal to confirm.
  reviewIntervalMonths: 12,
  // The data the system holds, on the shared scale (plan §5.6). The caller chooses it.
  hasClassification: true,
  ownerRequired: true,
  // The registry accepts target types that are not registered yet: Page is
  // LIT-27. No Page exists, so no runbook link can be made until it does.
  links: [
    { kind: 'belongs_to', targetType: 'project', label: 'Belongs to', inverseLabel: 'Systems' },
    { kind: 'hosted_on', targetType: 'vendor', label: 'Hosted on', inverseLabel: 'Hosts' },
    { kind: 'depends_on', targetType: 'system', label: 'Depends on', inverseLabel: 'Systems that depend on it' },
    { kind: 'depends_on', targetType: 'vendor', label: 'Depends on', inverseLabel: 'Systems that depend on it' },
    { kind: 'runbook', targetType: 'page', label: 'Runbooks', inverseLabel: 'Runbook for' },
  ],
  sortableDateFields: [SYSTEM_RESTORE_TESTED_FIELD],
  listColumns: ['kind'],
  // A retired system stays on record for the asset register, out of the everyday list (decision 49).
  hiddenStatuses: ['retired'],
}
