import { describe, expect, it } from 'vitest'

import { serverInstance } from '../../instance/server/settings.ts'
import { fieldControls } from '../../web/records/fieldControls.ts'
import { PERSON_PICKER_KEYWORD } from './fieldWidgets.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType } from './recordTypes.ts'
import { RECORD_TYPES } from './registry.ts'
import { holdsCardNumber, VENDOR_TYPE } from './vendorType.ts'

/** The smallest vendor the type accepts. */
const minimal = { contractingEntity: serverInstance.contractingEntities.values[0], renewalDate: '2027-07-01' } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(VENDOR_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

describe('a payment method', () => {
  it('refuses a card number, written with spaces, dashes or neither, and keeps text that only mentions a card', () => {
    for (const text of [
      '4111111111111111',
      '4111 1111 1111 1111',
      '4111-1111-1111-1111',
      'Amex 3782 822463 10005',
      'Visa 4222222222222 expires soon',
      '4111.1111.1111.1111',
      '4111  1111  1111  1111',
      '4111_1111/1111 - 1111',
      '４１１１ １１１１ １１１１ １１１１',
    ]) {
      expect(holdsCardNumber(text), text).toBe(true)
    }

    for (const text of ['Corporate card', 'Invoice, 30 days', 'Card ending 1234', 'Direct debit from account ending 987654', 'PO 2026-11-30', '123 456 789 012']) {
      expect(holdsCardNumber(text), text).toBe(false)
    }

    // Accepted: two dates written together read as one long number, and are refused.
    expect(holdsCardNumber('2026-11-30 2027-01-01')).toBe(true)

    const checked = checkFields(VENDOR_TYPE, { ...minimal, paymentMethod: '5555-5555-5555-4444' })
    expect(checked).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.paymentMethod', message: 'Name how we pay, not the card number' }] })
  })
})

describe('blank optional text', () => {
  it('refuses text of only spaces in each optional text field, rather than storing it empty', () => {
    for (const key of ['usedFor', 'paymentMethod']) {
      expect(issuesOf({ ...minimal, [key]: '   ' }), key).toEqual([`fields.${key}`])
    }

    expect(issuesOf({ ...minimal, breachNotificationTerms: '  \n  ' })).toEqual(['fields.breachNotificationTerms'])
    expect(issuesOf({ ...minimal, certifications: [{ kind: 'soc_2', detail: '   ' }] })).toEqual(['fields.certifications.0.detail'])
    expect(issuesOf({ ...minimal, usedFor: 'Email sending' })).toBe('valid')
  })
})

describe('the Vendor type', () => {
  it('needs an owner and a classification, and has the plan’s statuses', () => {
    expect(VENDOR_TYPE.statuses).toEqual(['evaluating', 'active', 'ending', 'ended'])
    expect(envelopeRefusal(VENDOR_TYPE, { status: 'active', classification: 'internal', ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(VENDOR_TYPE, { status: 'active', classification: null, ownerId: 'p' })).toBe('classification_required')
    expect(envelopeRefusal(VENDOR_TYPE, { status: 'paused', classification: 'internal', ownerId: 'p' })).toBe('invalid_status')
    expect(envelopeRefusal(VENDOR_TYPE, { status: 'evaluating', classification: 'health_information', ownerId: 'p' })).toBeNull()
  })

  it('needs a contracting entity and a renewal date, even while it is being evaluated', () => {
    expect(issuesOf(minimal)).toBe('valid')
    expect(issuesOf({ renewalDate: '2027-07-01' })).toEqual(['fields.contractingEntity'])
    expect(issuesOf({ contractingEntity: serverInstance.contractingEntities.values[0] })).toEqual(['fields.renewalDate'])
    expect(issuesOf({ ...minimal, contractingEntity: 'parent' })).toEqual(['fields.contractingEntity'])
    // The shared date schema reports both its format and its year check, so the path can appear twice.
    expect(new Set(issuesOf({ ...minimal, renewalDate: '1 July 2027' }))).toEqual(new Set(['fields.renewalDate']))
  })

  it('accepts a full contract, its data and its due diligence', () => {
    const full = {
      ...minimal,
      url: 'https://example.com',
      category: 'saas',
      usedFor: '  Hosting the web app  ',
      contractStartDate: '2026-07-01',
      contractEndDate: '2027-06-30',
      termMonths: 12,
      autoRenews: true,
      noticePeriodDays: 30,
      contractValue: 1200.5,
      currency: 'AUD',
      billingFrequency: 'monthly',
      paymentMethod: 'Corporate card',
      dataLocations: ['Australia', 'Singapore'],
      dueDiligenceStatus: 'approved_with_conditions',
      riskRating: 'medium',
      lastReviewedOn: '2026-11-01',
      reviewer: 'person-1',
      certifications: [{ kind: 'iso_27001', expiresOn: '2027-03-01' }, { kind: 'other', detail: 'IRAP' }],
      dpaSigned: true,
      dpaSignedOn: '2026-06-15',
      breachNotificationTerms: 'Within 72 hours.',
      subProcessors: [{ name: 'Cloud host', url: 'https://example.org/subprocessors' }, { name: 'Mail sender' }],
    }

    expect(checkFields(VENDOR_TYPE, full)).toEqual({ kind: 'valid', fields: { ...full, usedFor: 'Hosting the web app' } })
  })

  it('refuses an end before the start, a part-month term, a bad currency, a signing date on an unsigned DPA and an unknown field', () => {
    expect(issuesOf({ ...minimal, contractStartDate: '2027-01-01', contractEndDate: '2026-12-31' })).toEqual(['fields.contractEndDate'])
    expect(issuesOf({ ...minimal, termMonths: 1.5 })).toEqual(['fields.termMonths'])
    expect(issuesOf({ ...minimal, noticePeriodDays: -1 })).toEqual(['fields.noticePeriodDays'])
    expect(issuesOf({ ...minimal, currency: 'aud' })).toEqual(['fields.currency'])
    expect(issuesOf({ ...minimal, contractValue: -5 })).toEqual(['fields.contractValue'])
    expect(issuesOf({ ...minimal, dpaSigned: false, dpaSignedOn: '2026-01-01' })).toEqual(['fields.dpaSignedOn'])
    expect(issuesOf({ ...minimal, url: 'javascript:alert(1)' })).toEqual(['fields.url'])
    expect(issuesOf({ ...minimal, certifications: [{ kind: 'pci', expiresOn: '2027-01-01' }] })).toEqual(['fields.certifications.0.kind'])
    expect(issuesOf({ ...minimal, subProcessors: [{ name: ' ' }] })).toEqual(['fields.subProcessors.0.name'])
    // There is no field for card details, and the schema is strict.
    expect(issuesOf({ ...minimal, paymentMethod: 'Card 4111 1111 1111 1111' })).toEqual(['fields.paymentMethod'])
    expect(issuesOf({ ...minimal, cardNumber: '4111 1111 1111 1111' })).toEqual(['fields'])
  })

  it('accepts plain http and https addresses, and refuses one with sign-in details', () => {
    expect(issuesOf({ ...minimal, url: 'http://example.com', subProcessors: [{ name: 'Host', url: 'https://example.org/sub' }] })).toBe('valid')

    for (const address of ['https://user:pass@example.com', 'https://ghp_x@github.com/example/app', 'https://x-access-token:ghp_abc@github.com/org/repo']) {
      expect(checkFields(VENDOR_TYPE, { ...minimal, url: address }), address).toMatchObject({
        kind: 'invalid',
        issues: [{ path: 'fields.url', message: 'Leave sign-in details out of the address' }],
      })
      expect(issuesOf({ ...minimal, subProcessors: [{ name: 'Host', url: address }] }), address).toEqual(['fields.subProcessors.0.url'])
    }
  })

  it('takes its contracting entities and their help text from the instance', () => {
    expect(describeRecordType(RECORD_TYPES, 'vendor')?.fieldsSchema).toMatchObject({
      properties: {
        contractingEntity: {
          enum: [...serverInstance.contractingEntities.values],
          description: serverInstance.contractingEntities.vendorFieldDescription,
        },
        reviewer: { description: `A current Person in the ${serverInstance.personDirectory.name} workspace.` },
      },
    })
  })

  it('opens its list soonest renewal first, and shows the contracting entity and the renewal date', () => {
    expect(describeRecordType(RECORD_TYPES, 'vendor')).toMatchObject({
      sortableDateFields: ['renewalDate', 'contractEndDate', 'lastReviewedOn'],
      defaultSort: 'field:renewalDate',
      listColumns: ['contractingEntity', 'renewalDate'],
      hiddenStatuses: ['ended'],
      hasClassification: true,
      fixedClassification: null,
      ownerRequired: true,
    })
  })

  it('describes every field in a shape the generic form can show, with a Person picker for the reviewer', () => {
    const described = describeRecordType(RECORD_TYPES, 'vendor')

    if (described === null) {
      throw new Error('The production registry has no vendor type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'reviewer')?.kind).toBe('person')
    expect(described.fieldsSchema).toMatchObject({
      required: ['contractingEntity', 'renewalDate'],
      properties: { reviewer: { [PERSON_PICKER_KEYWORD]: true }, renewalDate: { type: 'string', format: 'date' } },
    })
  })
})
