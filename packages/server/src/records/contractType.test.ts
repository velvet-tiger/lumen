import { describe, expect, it } from 'vitest'

import { fieldControls } from '../../../web/src/records/fieldControls.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { CONTRACT_TYPE } from './contractType.ts'
import { CONTRACTING_ENTITY_PICKER_KEYWORD } from './fieldWidgets.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { describeRecordType } from './recordTypes.ts'

/** The smallest contract the type accepts. */
const minimal = { contractingEntity: 'acme', renewalDate: '2027-07-01' } as const

function issuesOf(fields: unknown): readonly string[] | 'valid' | 'too_large' {
  const checked = checkFields(CONTRACT_TYPE, fields)

  return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
}

describe('the Contract type (VEL-608)', () => {
  it('needs an owner, has no classification, and has its statuses', () => {
    expect(CONTRACT_TYPE.statuses).toEqual(['draft', 'active', 'ending', 'ended'])
    expect(envelopeRefusal(CONTRACT_TYPE, { status: 'active', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(CONTRACT_TYPE, { status: 'active', classification: null, ownerId: 'p' })).toBeNull()
    expect(envelopeRefusal(CONTRACT_TYPE, { status: 'paused', classification: null, ownerId: 'p' })).toBe('invalid_status')
  })

  it('needs one contracting entity key and a renewal date', () => {
    expect(issuesOf(minimal)).toBe('valid')
    expect(issuesOf({ renewalDate: '2027-07-01' })).toEqual(['fields.contractingEntity'])
    expect(issuesOf({ contractingEntity: 'acme' })).toEqual(['fields.renewalDate'])
    // The shape only: whether a key names an entry is the record service's check.
    expect(issuesOf({ ...minimal, contractingEntity: 'Acme Pty' })).toEqual(['fields.contractingEntity'])
    expect(issuesOf({ ...minimal, contractingEntity: ['acme'] })).toEqual(['fields.contractingEntity'])
    expect(issuesOf({ ...minimal, contractingEntity: '' })).toEqual(['fields.contractingEntity'])
  })

  it('accepts a full contract', () => {
    const full = {
      ...minimal,
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      termMonths: 12,
      autoRenews: true,
      noticePeriodDays: 30,
      value: 1200.5,
      currency: 'AUD',
      billingFrequency: 'annually',
      paymentMethod: '  Invoice, 30 days  ',
    }

    expect(checkFields(CONTRACT_TYPE, full)).toEqual({ kind: 'valid', fields: { ...full, paymentMethod: 'Invoice, 30 days' } })
  })

  it('refuses an end before the start, a card number, a bad currency, a part-month term and an unknown field', () => {
    expect(checkFields(CONTRACT_TYPE, { ...minimal, startDate: '2027-01-01', endDate: '2026-12-31' })).toMatchObject({
      kind: 'invalid',
      issues: [{ path: 'fields.endDate', message: 'The end date cannot be before the start date' }],
    })
    expect(issuesOf({ ...minimal, startDate: '2027-01-01', endDate: '2027-01-01' })).toBe('valid')
    expect(checkFields(CONTRACT_TYPE, { ...minimal, paymentMethod: 'Card 4111 1111 1111 1111' })).toMatchObject({
      kind: 'invalid',
      issues: [{ path: 'fields.paymentMethod', message: 'Name how we pay, not the card number' }],
    })
    expect(issuesOf({ ...minimal, paymentMethod: '   ' })).toEqual(['fields.paymentMethod'])
    expect(issuesOf({ ...minimal, currency: 'aud' })).toEqual(['fields.currency'])
    expect(issuesOf({ ...minimal, currency: 'AUDD' })).toEqual(['fields.currency'])
    expect(issuesOf({ ...minimal, termMonths: 1.5 })).toEqual(['fields.termMonths'])
    expect(issuesOf({ ...minimal, noticePeriodDays: -1 })).toEqual(['fields.noticePeriodDays'])
    expect(issuesOf({ ...minimal, value: -5 })).toEqual(['fields.value'])
    expect(issuesOf({ ...minimal, billingFrequency: 'weekly' })).toEqual(['fields.billingFrequency'])
    // There is no field for card details, and the schema is strict.
    expect(issuesOf({ ...minimal, cardNumber: '4111 1111 1111 1111' })).toEqual(['fields'])
  })

  it('marks the contracting entity as one key from the managed list', () => {
    expect(describeRecordType(FIXTURE_RECORD_TYPES, 'contract')?.fieldsSchema).toMatchObject({
      required: ['contractingEntity', 'renewalDate'],
      properties: {
        contractingEntity: { type: 'string', title: 'Contracting entity', [CONTRACTING_ENTITY_PICKER_KEYWORD]: true },
        renewalDate: { type: 'string', format: 'date' },
      },
    })
  })

  it('opens its list soonest renewal first, hides ended contracts, and links to one Vendor', () => {
    expect(describeRecordType(FIXTURE_RECORD_TYPES, 'contract')).toMatchObject({
      sortableDateFields: ['renewalDate', 'endDate'],
      defaultSort: 'field:renewalDate',
      listColumns: ['contractingEntity', 'renewalDate'],
      hiddenStatuses: ['ended'],
      hasClassification: false,
      ownerRequired: true,
      reviewIntervalMonths: 12,
      links: [{ kind: 'for', targetType: 'vendor', label: 'For', inverseLabel: 'Contracts', single: true }],
    })
  })

  it('describes every field in a shape the generic form can show, with a single contracting entity picker', () => {
    const described = describeRecordType(FIXTURE_RECORD_TYPES, 'contract')

    if (described === null) {
      throw new Error('The production registry has no contract type')
    }

    const controls = fieldControls(described.fieldsSchema)

    expect(controls.filter((control) => control.kind === 'unsupported')).toEqual([])
    expect(controls.find((control) => control.key === 'contractingEntity')).toMatchObject({ kind: 'contractingEntity', required: true })
  })
})
