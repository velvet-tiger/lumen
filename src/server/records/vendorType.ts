import { z } from 'zod'

import { serverInstance } from '../../instance/server/settings.ts'
import { contractingEntityKeysSchema } from './contractingEntityKeys.ts'
import { MULTILINE, PERSON_PICKER } from './fieldWidgets.ts'
import { fieldSort } from './recordSorts.ts'
import type { RecordTypeDefinition } from './recordTypes.ts'
import { multilineText, storableDateSchema, visibleText } from './textRules.ts'
import { webAddressSchema } from './webAddress.ts'

/**
 * Vendor: a system or service provider we buy from or outsource to (plan
 * §5.3). The name is the record's title, so it is not a field. What data
 * the vendor handles is the record's classification, on the shared scale
 * (plan §5.6), so it is not a field either.
 *
 * The due-diligence next review is the record's review date (decision 43),
 * so it drives the review queue with no second date to keep in step.
 *
 * Fields are flat, not grouped into objects, because the generic form shows
 * top-level fields and lists of rows only. Their titles say which group
 * each belongs to.
 *
 * Documents (contract, DPA, SOC 2 report, quotes) are attachments on the
 * record (VEL-530, ADR-0023), not fields here.
 * The vendor's Company in Kelpie (VEL-559) will be a Kelpie reference on the
 * record (VEL-557), not a field here.
 */

/** The field that names who holds the contract: keys from the managed list of contracting entities (ADR-0025). */
export const VENDOR_CONTRACTING_ENTITIES_FIELD = 'contractingEntities'
export const VENDOR_CATEGORIES = ['saas', 'infrastructure', 'professional_services', 'clinical_software', 'other'] as const
export const BILLING_FREQUENCIES = ['monthly', 'quarterly', 'annually', 'one_off', 'usage_based'] as const
export const DUE_DILIGENCE_STATUSES = ['not_started', 'in_review', 'approved', 'approved_with_conditions', 'rejected'] as const
export const RISK_RATINGS = ['low', 'medium', 'high'] as const
export const CERTIFICATION_KINDS = ['iso_27001', 'soc_2', 'other'] as const

/** The field every vendor list sorts on by default, and the needs-attention view reads (VEL-539). */
export const VENDOR_RENEWAL_DATE_FIELD = 'renewalDate'

const TEXT_MAX_CHARACTERS = 200
const LONG_TEXT_MAX_CHARACTERS = 4_000
const ADDRESS_MAX_CHARACTERS = 2_000
/** Enough for every country or region a vendor names. */
const DATA_LOCATIONS_MAX = 50
const CERTIFICATIONS_MAX = 20
const SUB_PROCESSORS_MAX = 100
/** Ten years. A longer term or notice period is a typing mistake. */
const MONTHS_MAX = 120
const DAYS_MAX = 3_650

/**
 * A run of 13 to 19 digits, with any run of spaces, dots, dashes, underscores
 * or slashes between them: the length of a payment card number, written as
 * people write one. Lumen never holds card details (AGENTS.md), so such text
 * is refused. Two dates written together also match; the refusal says what
 * to write instead.
 */
const CARD_NUMBER_LIKE = /\d(?:[ ._/-]*\d){12,18}/u

/**
 * True when the text holds what looks like a card number. NFKC first, so
 * full-width and other compatibility digits count as the digits they show.
 * Pure.
 */
export function holdsCardNumber(text: string): boolean {
  return CARD_NUMBER_LIKE.test(text.normalize('NFKC'))
}

const addressSchema = webAddressSchema(ADDRESS_MAX_CHARACTERS)

const certificationSchema = z
  .object({
    kind: z.enum(CERTIFICATION_KINDS).meta({ title: 'Certification' }),
    detail: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)).optional().meta({ title: 'Detail', description: 'Such as the scope, or the name of an "other" certification.' }),
    expiresOn: storableDateSchema.optional().meta({ title: 'Expires' }),
  })
  .strict()

const subProcessorSchema = z
  .object({
    name: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)).meta({ title: 'Name' }),
    url: addressSchema.optional().meta({ title: 'Address' }),
  })
  .strict()

const vendorFieldsSchema = z
  .object({
    url: addressSchema.optional().meta({ title: 'Website' }),
    category: z.enum(VENDOR_CATEGORIES).optional().meta({ title: 'Category' }),
    usedFor: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)).optional().meta({ title: 'What we use it for' }),
    [VENDOR_CONTRACTING_ENTITIES_FIELD]: contractingEntityKeysSchema({
      title: 'Contracting entities',
      description: 'The legal entities that hold a contract with this vendor. Choose each one that does.',
    }),
    contractStartDate: storableDateSchema.optional().meta({ title: 'Contract: start date' }),
    contractEndDate: storableDateSchema.optional().meta({ title: 'Contract: end date' }),
    termMonths: z.number().int().min(1).max(MONTHS_MAX).optional().meta({ title: 'Contract: term in months' }),
    autoRenews: z.boolean().optional().meta({ title: 'Contract: renews automatically' }),
    noticePeriodDays: z.number().int().min(0).max(DAYS_MAX).optional().meta({ title: 'Contract: notice period in days' }),
    renewalDate: storableDateSchema.meta({
      title: 'Contract: renewal date',
      description: 'When the contract renews or must be renegotiated. For a vendor under evaluation, the date a decision is due.',
    }),
    contractValue: z.number().min(0).max(1_000_000_000).optional().meta({ title: 'Contract: value' }),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u, { message: 'Use a three-letter currency code, such as AUD' })
      .optional()
      .meta({ title: 'Contract: currency', description: 'A three-letter code, such as AUD or USD.' }),
    billingFrequency: z.enum(BILLING_FREQUENCIES).optional().meta({ title: 'Contract: billing frequency' }),
    paymentMethod: visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS))
      .refine((text) => !holdsCardNumber(text), { message: 'Name how we pay, not the card number' })
      .optional()
      .meta({ title: 'Contract: payment method', description: 'How we pay, such as "Company card" or "Invoice". Never card details.' }),
    dataLocations: z
      .array(visibleText(z.string().trim().min(1).max(TEXT_MAX_CHARACTERS)))
      .max(DATA_LOCATIONS_MAX)
      .optional()
      .meta({ title: 'Data: locations', description: 'Countries or regions where the vendor stores or accesses our data. Needed for APP 8.' }),
    dueDiligenceStatus: z.enum(DUE_DILIGENCE_STATUSES).optional().meta({ title: 'Due diligence: status' }),
    riskRating: z.enum(RISK_RATINGS).optional().meta({ title: 'Due diligence: risk rating' }),
    lastReviewedOn: storableDateSchema
      .optional()
      .meta({ title: 'Due diligence: last reviewed', description: 'The next review is the record’s review date.' }),
    reviewer: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .meta({ title: 'Due diligence: reviewer', description: `A current Person in the ${serverInstance.personDirectory.name} workspace.`, ...PERSON_PICKER }),
    certifications: z
      .array(certificationSchema)
      .max(CERTIFICATIONS_MAX)
      .optional()
      .meta({ title: 'Due diligence: certifications', description: 'Certifications held, with their expiry dates.' }),
    dpaSigned: z.boolean().optional().meta({ title: 'Due diligence: DPA signed' }),
    dpaSignedOn: storableDateSchema.optional().meta({ title: 'Due diligence: DPA signed on' }),
    breachNotificationTerms: multilineText(z.string().trim().min(1).max(LONG_TEXT_MAX_CHARACTERS))
      .optional()
      .meta({ title: 'Due diligence: breach notification terms', ...MULTILINE }),
    subProcessors: z.array(subProcessorSchema).max(SUB_PROCESSORS_MAX).optional().meta({ title: 'Due diligence: sub-processors' }),
  })
  .strict()
  .superRefine((fields, context) => {
    // Dates are YYYY-MM-DD, so comparing them as text compares them as dates.
    if (fields.contractStartDate !== undefined && fields.contractEndDate !== undefined && fields.contractEndDate < fields.contractStartDate) {
      context.addIssue({
        code: 'custom',
        path: ['contractEndDate'],
        message: 'The end date cannot be before the start date',
        input: fields.contractEndDate,
      })
    }

    // A signing date says the DPA is signed, so "not signed" with a date is a contradiction.
    if (fields.dpaSignedOn !== undefined && fields.dpaSigned === false) {
      context.addIssue({ code: 'custom', path: ['dpaSignedOn'], message: 'A DPA that is not signed has no signing date', input: fields.dpaSignedOn })
    }
  })

export const VENDOR_TYPE: RecordTypeDefinition = {
  name: 'vendor',
  description: 'A system or service provider we buy from or outsource to, with its contract, the data it handles and its due diligence.',
  fields: vendorFieldsSchema,
  statuses: ['evaluating', 'active', 'ending', 'ended'],
  // A yearly due-diligence review, as the record's review date (decision 43). A proposal to confirm.
  reviewIntervalMonths: 12,
  // The data the vendor handles, on the shared scale (plan §5.6). The caller chooses it.
  hasClassification: true,
  ownerRequired: true,
  // Projects and Systems link to vendors, so a vendor declares no links of its own.
  links: [],
  sortableDateFields: [VENDOR_RENEWAL_DATE_FIELD, 'contractEndDate', 'lastReviewedOn'],
  defaultSort: fieldSort(VENDOR_RENEWAL_DATE_FIELD),
  listColumns: [VENDOR_CONTRACTING_ENTITIES_FIELD, VENDOR_RENEWAL_DATE_FIELD],
  // An ended vendor keeps its last renewal date, which would sort it first (decision 46).
  hiddenStatuses: ['ended'],
}
