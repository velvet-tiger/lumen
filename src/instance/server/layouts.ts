import type { RecordLayout } from '../../server/records/recordLayout.ts'

/**
 * How this instance lays out each record type's page and form (VEL-649).
 * The owner arranged them by hand. Core checks each one when it builds the
 * registry, so a layout that leaves out a field fails at start-up.
 */

/** The summary, body and documents on the left; the record's facts and links on the right. */
export const PROJECT_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        ['field:summary', 'body', 'field:documentationLinks', 'externalRefs', 'attachments', 'history'],
        ['status', 'owner', 'updated', 'tags', 'reviewBy', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** Who the person is and their work details on the left, then what they own; the record's facts and links on the right. */
export const PERSON_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'classification',
          'field:email',
          'field:title',
          'field:team',
          'field:manager',
          'field:employment',
          'field:startDate',
          'field:endDate',
          'field:location',
          'field:timezone',
          'updated',
          'body',
          'ownedRecords',
          'attachments',
          'history',
        ],
        ['status', 'owner', 'tags', 'reviewBy', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The body, then the contract and due diligence fields in order, on the left; the record's facts and links on the right. */
export const VENDOR_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'body',
          'classification',
          'field:url',
          'field:category',
          'field:usedFor',
          'field:contractingEntities',
          'field:contractStartDate',
          'field:contractEndDate',
          'field:termMonths',
          'field:autoRenews',
          'field:noticePeriodDays',
          'field:renewalDate',
          'field:contractValue',
          'field:currency',
          'field:billingFrequency',
          'field:paymentMethod',
          'field:dataLocations',
          'field:dueDiligenceStatus',
          'field:riskRating',
          'field:lastReviewedOn',
          'field:reviewer',
          'field:certifications',
          'field:dpaSigned',
          'field:dpaSignedOn',
          'field:breachNotificationTerms',
          'field:subProcessors',
          'externalRefs',
          'attachments',
          'history',
        ],
        ['updated', 'status', 'owner', 'tags', 'reviewBy', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The contract's terms, then the body, on the left; the record's facts and links on the right. */
export const CONTRACT_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'field:contractingEntity',
          'field:startDate',
          'field:endDate',
          'field:termMonths',
          'field:autoRenews',
          'field:noticePeriodDays',
          'field:renewalDate',
          'field:value',
          'field:currency',
          'field:billingFrequency',
          'field:paymentMethod',
          'body',
          'attachments',
          'history',
        ],
        ['status', 'owner', 'tags', 'reviewBy', 'updated', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The body, then what the framework is and who issues it, on the left; the record's facts and links on the right. */
export const FRAMEWORK_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        ['body', 'field:kind', 'field:appliesTo', 'field:edition', 'field:issuingBody', 'field:sourceUrl', 'field:targetDate', 'attachments', 'history'],
        ['status', 'owner', 'tags', 'reviewBy', 'updated', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** Whether and why the obligation applies, with its status and review date, on the left; the record's other facts and links on the right. */
export const OBLIGATION_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'status',
          'reviewBy',
          'field:reference',
          'field:group',
          'field:appliesTo',
          'field:applicabilityReason',
          'field:sourceUrl',
          'body',
          'attachments',
          'history',
        ],
        ['owner', 'tags', 'updated', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The body, then how the control is checked and how often, on the left; the record's facts and links on the right. */
export const CONTROL_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'body',
          'field:appliesTo',
          'field:howWeCheck',
          'field:evidenceEveryMonths',
          'field:warnBeforeDays',
          'field:reviewEveryMonths',
          'updated',
          'attachments',
          'history',
        ],
        ['status', 'owner', 'tags', 'reviewBy', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The body, then what the evidence is and the dates it counts for, on the left; the record's facts and links on the right. */
export const EVIDENCE_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        ['body', 'field:kind', 'field:collectedOn', 'field:expiresOn', 'field:periodStart', 'field:periodEnd', 'field:sourceUrl', 'attachments', 'history'],
        ['status', 'owner', 'tags', 'reviewBy', 'updated', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}

/** The body and its files on the left; the record's facts, what kind of page it is, whom it binds and its links on the right, with the form's change notes and buttons at their foot. */
export const PAGE_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        ['body', 'updated', 'attachments', 'history'],
        ['status', 'owner', 'tags', 'reviewBy', 'field:kind', 'field:appliesTo', 'classification', 'links'],
      ],
      widths: [2, 1],
    },
  ],
  // The change notes and Save sit under the page's details, beside the body.
  formActions: 'column',
}

/** The body and how the system runs on the left; the record's facts and links on the right. */
export const SYSTEM_LAYOUT: RecordLayout = {
  sections: [
    {
      columns: [
        [
          'body',
          'field:stack',
          'field:kind',
          'classification',
          'field:locations',
          'field:personalInformation',
          'field:retentionRule',
          'field:accessGrantor',
          'field:accessMethod',
          'field:backupLocation',
          'field:backupFrequency',
          'field:lastRestoreTestedOn',
          'updated',
          'attachments',
          'history',
        ],
        ['status', 'owner', 'tags', 'reviewBy', 'links'],
      ],
      widths: [2, 1],
    },
  ],
}
