import { z } from 'zod'

import { MULTILINE } from './fieldWidgets.ts'
import { multilineText, visibleText } from './textRules.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { webAddressSchema } from './webAddress.ts'

/**
 * Project: something we run or operate (plan §5.3). Its name is the record's
 * title, so it is not a field. Its documentation is the markdown body, plus
 * the links in `documentationLinks`.
 */

/** About one paragraph. Long enough for a full paragraph, short enough to show in a list. */
export const PROJECT_SUMMARY_MAX_CHARACTERS = 2_000

/** Enough for every repository, design document and Linear project a project could need. */
export const PROJECT_DOCUMENTATION_LINKS_MAX = 50

const addressSchema = webAddressSchema(2_000).meta({ title: 'Address' })

const documentationLinkSchema = z
  .object({
    label: visibleText(z.string().trim().min(1).max(200)).meta({ title: 'Label' }),
    url: addressSchema,
  })
  .strict()

const projectFieldsSchema = z
  .object({
    summary: multilineText(z.string().trim().min(1).max(PROJECT_SUMMARY_MAX_CHARACTERS))
      .optional()
      .meta({ title: 'Summary', description: 'One paragraph on what the project is.', ...MULTILINE }),
    documentationLinks: z
      .array(documentationLinkSchema)
      .max(PROJECT_DOCUMENTATION_LINKS_MAX)
      .optional()
      .meta({ title: 'Documentation links', description: 'Repository docs, design docs and Linear projects.' }),
  })
  .strict()

export const PROJECT_TYPE: RecordTypeDefinition = {
  name: 'project',
  description: 'Something we run or operate, such as a service or a programme of work. Systems are built and deployed for a Project.',
  fields: projectFieldsSchema,
  statuses: ['idea', 'active', 'paused', 'retired'],
  // The plan sets no interval for projects. A yearly check that a project's
  // summary and links are still right is a proposal, to confirm.
  reviewIntervalMonths: 12,
  // Plan §5.6 gives the classification scale to Vendors, Systems and Pages.
  // A project's data lives in its Systems, which carry the classification.
  hasClassification: false,
  ownerRequired: true,
  // A System also declares "Belongs to" a Project, from its own side.
  links: [
    { kind: 'uses', targetType: 'system', label: 'Uses', inverseLabel: 'Used by' },
    { kind: 'depends_on', targetType: 'vendor', label: 'Depends on', inverseLabel: 'Projects that depend on it' },
  ],
}
