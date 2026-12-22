import { describe, expect, it } from 'vitest'

import { compareNatural, computeCoverage, daysBetween, evidenceEndsOn, groupKey } from './coverage.ts'
import type { CoverageControlInput, CoverageEvidenceInput, CoverageInput, CoverageObligationInput, CoverageState } from './coverage.ts'

const ENTITY = 'acme'
const AS_AT = '2026-12-06'

function obligation(id: string, overrides: Partial<CoverageObligationInput> = {}): CoverageObligationInput {
  return {
    id,
    workspaceId: 'w',
    title: `Obligation ${id}`,
    status: 'applies',
    archived: false,
    reference: id,
    group: null,
    appliesTo: [ENTITY],
    applicabilityReason: null,
    restrictedControls: 0,
    ...overrides,
  }
}

function control(id: string, overrides: Partial<CoverageControlInput> = {}): CoverageControlInput {
  return {
    id,
    workspaceId: 'w',
    title: `Control ${id}`,
    status: 'in_place',
    archived: false,
    appliesTo: [ENTITY],
    warnBeforeDays: null,
    evidenceEveryMonths: null,
    ...overrides,
  }
}

function evidence(id: string, collectedOn: string, expiresOn: string, overrides: Partial<CoverageEvidenceInput> = {}): CoverageEvidenceInput {
  return { id, workspaceId: 'w', title: `Evidence ${id}`, status: 'current', archived: false, collectedOn, expiresOn, periodStart: null, periodEnd: null, ...overrides }
}

/** One obligation, addressed by each control, and each piece of evidence supporting the first control unless it names one. */
function single(
  controls: readonly CoverageControlInput[],
  items: readonly (CoverageEvidenceInput & { readonly supports?: string })[] = [],
  overrides: Partial<CoverageInput> = {},
  obligationOverrides: Partial<CoverageObligationInput> = {},
): CoverageInput {
  return {
    contractingEntity: ENTITY,
    asAt: AS_AT,
    obligations: [obligation('o1', obligationOverrides)],
    controls,
    evidence: items,
    addresses: controls.map((item) => ({ controlId: item.id, obligationId: 'o1' })),
    supports: items.map((item) => ({ evidenceId: item.id, controlId: item.supports ?? controls[0]?.id ?? 'none' })),
    restrictedObligations: 0,
    ...overrides,
  }
}

function stateOf(input: CoverageInput): CoverageState {
  const first = computeCoverage(input).groups[0]?.obligations[0]

  if (first === undefined) {
    throw new Error('No obligation in the coverage')
  }

  return first.state
}

describe('applicability (§7.1)', () => {
  it('sorts each obligation by whether it applies before judging readiness', () => {
    expect(stateOf(single([control('c1')], [], {}, { status: 'not_applicable', applicabilityReason: 'No card data' }))).toBe('not_applicable')
    expect(stateOf(single([control('c1')], [], {}, { appliesTo: ['other'] }))).toBe('not_for_entity')
    expect(stateOf(single([control('c1')], [], {}, { status: 'under_assessment' }))).toBe('under_assessment')
    expect(stateOf(single([], []))).toBe('gap')
  })

  it('shows the reason beside an obligation that does not apply, and gives it no controls', () => {
    const coverage = computeCoverage(single([control('c1')], [], {}, { status: 'not_applicable', applicabilityReason: 'No card data' }))

    expect(coverage.groups[0]?.obligations[0]).toMatchObject({ applicabilityReason: 'No card data', controls: [], needsWork: false })
  })
})

describe('which evidence counts for a control (§7.2)', () => {
  it('ends evidence at the earlier of its expiry and its collection plus "evidence every"', () => {
    expect(evidenceEndsOn({ collectedOn: '2026-01-31', expiresOn: '2027-12-31' }, { evidenceEveryMonths: null })).toBe('2027-12-31')
    expect(evidenceEndsOn({ collectedOn: '2026-01-31', expiresOn: '2027-12-31' }, { evidenceEveryMonths: 1 })).toBe('2026-02-28')
    expect(evidenceEndsOn({ collectedOn: '2026-01-31', expiresOn: '2026-02-01' }, { evidenceEveryMonths: 12 })).toBe('2026-02-01')
  })

  it('does not count evidence collected after the as-at date', () => {
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-12-07', '2027-12-31')]))).toBe('no_evidence')
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-12-06', '2027-12-31')]))).toBe('met')
  })

  it('stops counting evidence after its end date, and counts it on that date', () => {
    expect(stateOf(single([control('c1')], [evidence('e1', '2025-01-01', '2026-12-06')]))).toBe('expiring_soon')
    expect(stateOf(single([control('c1')], [evidence('e1', '2025-01-01', '2026-12-05')]))).toBe('evidence_expired')
  })

  it('lets "evidence every" shorten how long evidence counts for one control', () => {
    const items = [evidence('e1', '2026-01-01', '2027-12-31')]

    expect(stateOf(single([control('c1')], items))).toBe('met')
    expect(stateOf(single([control('c1', { evidenceEveryMonths: 6 })], items))).toBe('evidence_expired')
  })

  it('ignores superseded and archived evidence', () => {
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-01-01', '2027-12-31', { status: 'superseded' })]))).toBe('no_evidence')
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-01-01', '2027-12-31', { archived: true })]))).toBe('no_evidence')
  })

  it('keeps a control evidenced by one piece of evidence when another has expired', () => {
    expect(stateOf(single([control('c1')], [evidence('old', '2024-01-01', '2025-01-01'), evidence('new', '2026-06-01', '2027-06-01')]))).toBe('met')
  })

  it('lists the evidence that counts, latest end first, with its end date for the control and its period', () => {
    const coverage = computeCoverage(
      single([control('c1')], [evidence('a', '2026-01-01', '2027-01-31', { periodStart: '2025-10-01', periodEnd: '2025-12-31' }), evidence('b', '2026-06-01', '2027-06-01'), evidence('gone', '2024-01-01', '2025-01-01')]),
    )

    expect(coverage.groups[0]?.obligations[0]?.controls[0]).toMatchObject({
      latestEndsOn: '2027-06-01',
      warnBeforeDays: 60,
      evidence: [
        { id: 'b', endsOn: '2027-06-01', collectedOn: '2026-06-01', periodStart: null, periodEnd: null },
        { id: 'a', endsOn: '2027-01-31', collectedOn: '2026-01-01', periodStart: '2025-10-01', periodEnd: '2025-12-31' },
      ],
    })
  })
})

describe('readiness of an obligation that applies (§7.3)', () => {
  it('is met when an in-place control’s latest evidence ends further away than its warning window', () => {
    // 61 days after the as-at date, against the default 60.
    expect(daysBetween(AS_AT, '2027-02-05')).toBe(61)
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-01-01', '2027-02-05')]))).toBe('met')
  })

  it('is expiring soon exactly on the warning boundary, and inside it', () => {
    expect(daysBetween(AS_AT, '2027-02-04')).toBe(60)
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-01-01', '2027-02-04')]))).toBe('expiring_soon')
    expect(stateOf(single([control('c1')], [evidence('e1', '2026-01-01', '2026-12-20')]))).toBe('expiring_soon')
  })

  it('uses each control’s own warning window', () => {
    const items = [evidence('e1', '2026-01-01', '2026-12-20')]

    expect(stateOf(single([control('c1', { warnBeforeDays: 10 })], items))).toBe('met')
    expect(stateOf(single([control('c1', { warnBeforeDays: 14 })], items))).toBe('expiring_soon')
  })

  it('takes the best control: one met control beats one expiring soon', () => {
    const coverage = single(
      [control('c1'), control('c2')],
      [
        { ...evidence('soon', '2026-01-01', '2026-12-20'), supports: 'c1' },
        { ...evidence('later', '2026-01-01', '2027-12-01'), supports: 'c2' },
      ],
    )

    expect(stateOf(coverage)).toBe('met')
  })

  it('is evidence expired when an in-place control had evidence that counted, and none counts now', () => {
    expect(stateOf(single([control('c1')], [evidence('e1', '2025-01-01', '2025-12-31')]))).toBe('evidence_expired')
  })

  it('is no evidence when an in-place control never had evidence that counted', () => {
    expect(stateOf(single([control('c1')]))).toBe('no_evidence')
  })

  it('is control not in place when relevant controls exist and none is in place', () => {
    // Evidence does not help a control that is not in place.
    expect(stateOf(single([control('c1', { status: 'planned' }), control('c2', { status: 'needs_work' })], [evidence('e1', '2026-01-01', '2027-12-31')]))).toBe(
      'control_not_in_place',
    )
  })

  it('cannot confirm when no visible control is relevant and a restricted one addresses it', () => {
    expect(stateOf(single([], [], {}, { restrictedControls: 1 }))).toBe('cannot_confirm')
    expect(stateOf(single([control('c1', { status: 'retired' })], [], {}, { restrictedControls: 2 }))).toBe('cannot_confirm')
    // A visible relevant control decides, whatever the restricted ones are.
    expect(stateOf(single([control('c1', { status: 'planned' })], [], {}, { restrictedControls: 1 }))).toBe('control_not_in_place')
  })

  it('is a gap when no control addresses it', () => {
    expect(stateOf(single([]))).toBe('gap')
  })

  it('ignores retired and archived controls, and controls for another contracting entity', () => {
    const items = [evidence('e1', '2026-01-01', '2027-12-31')]

    expect(stateOf(single([control('c1', { status: 'retired' })], items))).toBe('gap')
    expect(stateOf(single([control('c1', { archived: true })], items))).toBe('gap')
    expect(stateOf(single([control('c1', { appliesTo: ['other'] })], items))).toBe('gap')
  })

  it('marks needs work beside a working control, and still counts the obligation met (decision 128)', () => {
    const coverage = computeCoverage(single([control('c1'), control('c2', { status: 'needs_work' })], [evidence('e1', '2026-01-01', '2027-12-31')]))

    expect(coverage.groups[0]?.obligations[0]).toMatchObject({ state: 'met', needsWork: true })
    expect(computeCoverage(single([control('c1')], [evidence('e1', '2026-01-01', '2027-12-31')])).groups[0]?.obligations[0]?.needsWork).toBe(false)
  })

  it('reports how many restricted controls address each obligation', () => {
    const coverage = computeCoverage(single([control('c1')], [evidence('e1', '2026-01-01', '2027-12-31')], {}, { restrictedControls: 3 }))

    expect(coverage.groups[0]?.obligations[0]).toMatchObject({ state: 'met', restrictedControls: 3 })
  })

  it('ignores an archived obligation', () => {
    expect(computeCoverage(single([], [], {}, { archived: true })).groups).toEqual([])
  })
})

describe('grouping and order', () => {
  it('groups by the group after trimming and ignoring case, and sorts groups and references in natural order', () => {
    const coverage = computeCoverage({
      contractingEntity: ENTITY,
      asAt: AS_AT,
      obligations: [
        obligation('A.5.10', { group: 'Annex A.5' }),
        obligation('A.10.1', { group: 'Annex A.10' }),
        obligation('A.5.9', { group: 'annex a.5 ' }),
        obligation('X', { group: null, reference: null, title: 'No group' }),
        obligation('A.5.2', { group: '  Annex A.5' }),
      ],
      controls: [],
      evidence: [],
      addresses: [],
      supports: [],
      restrictedObligations: 0,
    })

    expect(coverage.groups.map((group) => [group.name, group.obligations.map((item) => item.reference)])).toEqual([
      ['Annex A.5', ['A.5.2', 'A.5.9', 'A.5.10']],
      ['Annex A.10', ['A.10.1']],
      [null, [null]],
    ])
  })

  it('compares in natural order', () => {
    expect(['A.5.10', 'A.5.9', 'A.5.1', 'APP 11', 'APP 2'].sort(compareNatural)).toEqual(['A.5.1', 'A.5.9', 'A.5.10', 'APP 2', 'APP 11'])
    expect(groupKey('  Annex A.5 ')).toBe('annex a.5')
    expect(groupKey('   ')).toBeNull()
  })
})

describe('the framework verdict (§7.4)', () => {
  it('is ready when every obligation is met, expiring soon, not applicable or not for this contracting entity', () => {
    const coverage = computeCoverage({
      contractingEntity: ENTITY,
      asAt: AS_AT,
      obligations: [obligation('1'), obligation('2'), obligation('3', { status: 'not_applicable', applicabilityReason: 'r' }), obligation('4', { appliesTo: ['other'] })],
      controls: [control('c1'), control('c2')],
      evidence: [evidence('e1', '2026-01-01', '2027-12-31'), evidence('e2', '2026-01-01', '2026-12-20')],
      addresses: [
        { controlId: 'c1', obligationId: '1' },
        { controlId: 'c2', obligationId: '2' },
      ],
      supports: [
        { evidenceId: 'e1', controlId: 'c1' },
        { evidenceId: 'e2', controlId: 'c2' },
      ],
      restrictedObligations: 0,
    })

    expect(coverage.verdict).toEqual({ ready: true, blocking: 0 })
    expect(coverage.counts).toMatchObject({ met: 1, expiring_soon: 1, not_applicable: 1, not_for_entity: 1, gap: 0 })
  })

  it('is not ready otherwise, with the count of obligations that stop it, restricted obligations included', () => {
    const coverage = computeCoverage({
      contractingEntity: ENTITY,
      asAt: AS_AT,
      obligations: [obligation('1'), obligation('2', { status: 'under_assessment' }), obligation('3')],
      controls: [control('c1')],
      evidence: [evidence('e1', '2026-01-01', '2027-12-31')],
      addresses: [{ controlId: 'c1', obligationId: '1' }],
      supports: [{ evidenceId: 'e1', controlId: 'c1' }],
      restrictedObligations: 2,
    })

    expect(coverage.verdict).toEqual({ ready: false, blocking: 4 })
    expect(coverage.counts).toMatchObject({ met: 1, under_assessment: 1, gap: 1 })
    expect(coverage.restrictedObligations).toBe(2)
  })

  it('judges one control for two obligations, and one piece of evidence for two controls, each by its own rules', () => {
    const coverage = computeCoverage({
      contractingEntity: ENTITY,
      asAt: AS_AT,
      obligations: [obligation('1'), obligation('2')],
      controls: [control('c1'), control('c2', { evidenceEveryMonths: 3 })],
      evidence: [evidence('e1', '2026-06-01', '2027-12-31')],
      addresses: [
        { controlId: 'c1', obligationId: '1' },
        { controlId: 'c2', obligationId: '2' },
        { controlId: 'c1', obligationId: '2' },
      ],
      supports: [
        { evidenceId: 'e1', controlId: 'c1' },
        { evidenceId: 'e1', controlId: 'c2' },
      ],
      restrictedObligations: 0,
    })

    const [first, second] = coverage.groups[0]?.obligations ?? []
    expect(first?.state).toBe('met')
    expect(second?.state).toBe('met')
    expect(second?.controls.map((item) => [item.id, item.latestEndsOn])).toEqual([
      ['c1', '2027-12-31'],
      ['c2', null],
    ])
  })
})
