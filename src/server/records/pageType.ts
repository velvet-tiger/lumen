import { z } from 'zod'

import { serverInstance } from '../../instance/server/settings.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { CONTRACTING_ENTITIES } from './vendorType.ts'

/**
 * Page: a handbook page (plan §5.3). The title and the markdown body are the
 * envelope, so they are not fields. Pages nest into the handbook tree, which
 * is kept in its own table (`page_tree`, ADR-0012), not in the fields: a
 * move rewrites one row, and the database keeps every parent real.
 *
 * A draft is seen by editors and owners only (ADR-0011). A viewer sees
 * published pages. Archiving stands in for an "archived" status.
 *
 * Fields are flat, like every other type, so the generic form shows them.
 */

export const PAGE_RECORD_TYPE = 'page'

export const PAGE_KINDS = ['policy', 'procedure', 'guide', 'reference'] as const

/** The status a viewer never sees. */
export const PAGE_DRAFT_STATUS = 'draft'

const pageFieldsSchema = z
  .object({
    kind: z.enum(PAGE_KINDS).optional().meta({ title: 'Kind' }),
    appliesTo: z
      .enum(CONTRACTING_ENTITIES)
      .optional()
      .meta({ title: 'Applies to', description: serverInstance.contractingEntities.pageFieldDescription }),
  })
  .strict()
  .superRefine((fields, context) => {
    // A policy binds an entity, so it must say which. Nothing else does, so nothing else may.
    if (fields.kind === 'policy' && fields.appliesTo === undefined) {
      context.addIssue({ code: 'custom', path: ['appliesTo'], message: 'A policy must say which entity it applies to', input: fields.appliesTo })
    }

    if (fields.kind !== 'policy' && fields.appliesTo !== undefined) {
      context.addIssue({ code: 'custom', path: ['appliesTo'], message: 'Only a policy says which entity it applies to', input: fields.appliesTo })
    }
  })

export const PAGE_TYPE: RecordTypeDefinition = {
  name: PAGE_RECORD_TYPE,
  description: 'A handbook page, such as a policy, procedure or guide. Pages nest into the handbook tree.',
  fields: pageFieldsSchema,
  statuses: [PAGE_DRAFT_STATUS, 'published'],
  // A yearly check that a handbook page is still right. A proposal to confirm.
  reviewIntervalMonths: 12,
  // A page can hold anything from a public guide to a procedure naming personal information. The caller chooses.
  hasClassification: true,
  ownerRequired: true,
  links: [
    { kind: 'related', targetType: PAGE_RECORD_TYPE, label: 'Related pages', inverseLabel: 'Related pages' },
    { kind: 'about', targetType: 'project', label: 'About', inverseLabel: 'Handbook pages' },
    { kind: 'about', targetType: 'system', label: 'About', inverseLabel: 'Handbook pages' },
    { kind: 'about', targetType: 'vendor', label: 'About', inverseLabel: 'Handbook pages' },
  ],
  listColumns: ['kind'],
  editorOnlyStatuses: [PAGE_DRAFT_STATUS],
  bodyRequired: true,
}
