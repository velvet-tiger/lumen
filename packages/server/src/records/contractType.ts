import { z } from 'zod'

import { contractingEntityKeyField } from './contractingEntityKeys.ts'
import { BILLING_FREQUENCIES, CONTRACT_DAYS_MAX, CONTRACT_MONTHS_MAX, CONTRACT_VALUE_MAX, checkContractDateOrder, currencySchema, paymentMethodSchema } from './contractTerms.ts'
import { fieldSort } from './recordSorts.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { storableDateSchema } from './textRules.ts'

/**
 * Contract: one agreement we hold with a Vendor (VEL-608), such as a
 * subscription, a statement of work or a support agreement. The name is the
 * record's title, so it is not a field. One contracting entity holds it.
 *
 * The Vendor is a "For" link, at most one per contract. A link can only be
 * made once the record exists, so it is not required on create (decision 47).
 * TODO(VEL-539): the needs-attention view shows a Contract with no "For" link
 * as a gap.
 *
 * The signed contract and any schedules are attachments on the record
 * (VEL-530, ADR-0023), not fields here.
 * TODO(VEL-610): a Contract keeps notes, not a body.
 *
 * Fields are flat, not grouped into objects, because the generic form shows
 * top-level fields and lists of rows only. The rules for the terms a Vendor
 * also records live in `contractTerms.ts`, so the two agree.
 *
 * A Contract has no classification: the data a supplier handles is on its
 * Vendor, on the shared scale (plan §5.6).
 */

/** The field that names who holds the contract: one key from the managed list of contracting entities (ADR-0025). */
export const CONTRACT_CONTRACTING_ENTITY_FIELD = 'contractingEntity'

/** The field every contract list sorts on by default, and the needs-attention view reads (VEL-539). */
export const CONTRACT_RENEWAL_DATE_FIELD = 'renewalDate'

/** The link from a Contract to its Vendor. */
export const CONTRACT_FOR_LINK_KIND = 'for'

const contractFieldsSchema = z
  .object({
    [CONTRACT_CONTRACTING_ENTITY_FIELD]: contractingEntityKeyField({
      title: 'Contracting entity',
      description: 'The legal entity that holds this contract.',
    }),
    startDate: storableDateSchema.optional().meta({ title: 'Start date' }),
    endDate: storableDateSchema.optional().meta({ title: 'End date' }),
    termMonths: z.number().int().min(1).max(CONTRACT_MONTHS_MAX).optional().meta({ title: 'Term in months' }),
    autoRenews: z.boolean().optional().meta({ title: 'Renews automatically' }),
    noticePeriodDays: z.number().int().min(0).max(CONTRACT_DAYS_MAX).optional().meta({ title: 'Notice period in days' }),
    [CONTRACT_RENEWAL_DATE_FIELD]: storableDateSchema.meta({
      title: 'Renewal date',
      description: 'When the contract renews or must be renegotiated. For a contract under evaluation, the date a decision is due.',
    }),
    value: z.number().min(0).max(CONTRACT_VALUE_MAX).optional().meta({ title: 'Value' }),
    currency: currencySchema.meta({ title: 'Currency', description: 'A three-letter code, such as AUD or USD.' }),
    billingFrequency: z.enum(BILLING_FREQUENCIES).optional().meta({ title: 'Billing frequency' }),
    paymentMethod: paymentMethodSchema.meta({ title: 'Payment method', description: 'How we pay, such as "Company card" or "Invoice". Never card details.' }),
  })
  .strict()
  .superRefine((fields, context) => {
    checkContractDateOrder(fields, { startKey: 'startDate', endKey: 'endDate' }, context)
  })

export const CONTRACT_TYPE: RecordTypeDefinition = {
  name: 'contract',
  description: 'One agreement we hold with a Vendor, such as a subscription or a statement of work: its dates, renewal, value and who holds it. Links to its Vendor with "For".',
  fields: contractFieldsSchema,
  // A proposal to confirm.
  statuses: ['draft', 'active', 'ending', 'ended'],
  // A yearly check that the contract's terms are still right. A proposal to confirm.
  reviewIntervalMonths: 12,
  // The data the supplier handles is classified on its Vendor.
  hasClassification: false,
  ownerRequired: true,
  links: [{ kind: CONTRACT_FOR_LINK_KIND, targetType: 'vendor', label: 'For', inverseLabel: 'Contracts', single: true }],
  sortableDateFields: [CONTRACT_RENEWAL_DATE_FIELD, 'endDate'],
  defaultSort: fieldSort(CONTRACT_RENEWAL_DATE_FIELD),
  listColumns: [CONTRACT_CONTRACTING_ENTITY_FIELD, CONTRACT_RENEWAL_DATE_FIELD],
  // An ended contract keeps its last renewal date, which would sort it first (as for a Vendor, decision 46).
  hiddenStatuses: ['ended'],
}
