import { CONTROL_IN_PLACE_STATUS, CONTROL_NEEDS_WORK_STATUS, CONTROL_RETIRED_STATUS, CONTROL_WARN_BEFORE_DAYS_DEFAULT } from '../records/controlType.ts'
import { EVIDENCE_CURRENT_STATUS } from '../records/evidenceType.ts'
import { OBLIGATION_APPLIES_STATUS, OBLIGATION_NOT_APPLICABLE_STATUS } from '../records/obligationType.ts'
import { addMonths } from '../records/reviewDate.ts'

/**
 * The coverage view's rules (compliance design §7, decision 131): which
 * obligations of one framework apply to a contracting entity, and how ready
 * each one is on an as-at date. Pure: the service reads the records and
 * links the caller can see, and this works out the answer.
 *
 * Dates are calendar dates, `YYYY-MM-DD`, in UTC, like review dates.
 */

/** An obligation of the framework, as the caller can see it. */
export interface CoverageObligationInput {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly status: string
  readonly archived: boolean
  readonly reference: string | null
  readonly group: string | null
  readonly appliesTo: readonly string[]
  readonly applicabilityReason: string | null
  /** How many controls address it that sit where the caller cannot see them (decision 30). */
  readonly restrictedControls: number
}

/** A control that addresses one of the obligations, as the caller can see it. */
export interface CoverageControlInput {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly status: string
  readonly archived: boolean
  readonly appliesTo: readonly string[]
  /** Null: the default, CONTROL_WARN_BEFORE_DAYS_DEFAULT. */
  readonly warnBeforeDays: number | null
  /** Null: evidence counts until its own expiry. */
  readonly evidenceEveryMonths: number | null
}

/** Evidence that supports one of the controls, as the caller can see it. */
export interface CoverageEvidenceInput {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly status: string
  readonly archived: boolean
  readonly collectedOn: string
  readonly expiresOn: string
  readonly periodStart: string | null
  readonly periodEnd: string | null
}

export interface CoverageInput {
  readonly contractingEntity: string
  readonly asAt: string
  readonly obligations: readonly CoverageObligationInput[]
  readonly controls: readonly CoverageControlInput[]
  readonly evidence: readonly CoverageEvidenceInput[]
  /** "Addresses" links between visible records: control to obligation. */
  readonly addresses: readonly { readonly controlId: string; readonly obligationId: string }[]
  /** "Supports" links between visible records: evidence to control. */
  readonly supports: readonly { readonly evidenceId: string; readonly controlId: string }[]
  /**
   * Obligations linked to the framework that sit where the caller cannot see
   * them. Nothing about them can be confirmed, so each stops the framework
   * being ready.
   */
  readonly restrictedObligations: number
}

/**
 * Where an obligation stands, in one value: its applicability (§7.1) when
 * it does not apply, or its readiness state (§7.3) when it does.
 */
export const COVERAGE_STATES = [
  'met',
  'expiring_soon',
  'evidence_expired',
  'no_evidence',
  'control_not_in_place',
  'cannot_confirm',
  'gap',
  'under_assessment',
  'not_for_entity',
  'not_applicable',
] as const

export type CoverageState = (typeof COVERAGE_STATES)[number]

/** The states that do not stop a framework being ready (§7.4). */
const READY_STATES: ReadonlySet<CoverageState> = new Set<CoverageState>(['met', 'expiring_soon', 'not_for_entity', 'not_applicable'])

/** One piece of evidence that counts for a control on the as-at date. */
export interface CountingEvidence {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly collectedOn: string
  /** The last date it counts for this control: the earlier of its expiry and its collection plus the control's "evidence every". */
  readonly endsOn: string
  readonly periodStart: string | null
  readonly periodEnd: string | null
}

/** A relevant control of an obligation (§7.3), with the evidence that counts for it. */
export interface ControlCoverage {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly status: string
  readonly warnBeforeDays: number
  /** Latest end first: the first keeps the control evidenced longest. */
  readonly evidence: readonly CountingEvidence[]
  /** The latest end date among `evidence`, or null when none counts. */
  readonly latestEndsOn: string | null
}

export interface ObligationCoverage {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly status: string
  readonly reference: string | null
  readonly group: string | null
  readonly applicabilityReason: string | null
  readonly state: CoverageState
  /** True when a relevant control is `needs_work`, so a known weakness shows beside a met obligation (decision 128). */
  readonly needsWork: boolean
  /** Controls that address it where the caller cannot see them. They never count towards "Met". */
  readonly restrictedControls: number
  /** Its relevant controls, by title. Empty for an obligation that does not apply. */
  readonly controls: readonly ControlCoverage[]
}

export interface CoverageGroup {
  /** The group as the first obligation in it spells it, trimmed. Null for obligations with no group. */
  readonly name: string | null
  readonly obligations: readonly ObligationCoverage[]
}

export interface CoverageVerdict {
  /** True when every obligation is met, expiring soon, not applicable, or not for this contracting entity, and none is restricted. */
  readonly ready: boolean
  /** How many obligations stop it being ready, restricted ones included. */
  readonly blocking: number
}

export interface Coverage {
  readonly contractingEntity: string
  readonly asAt: string
  readonly verdict: CoverageVerdict
  readonly counts: Readonly<Record<CoverageState, number>>
  /** Obligations of the framework the caller cannot see, so cannot judge. */
  readonly restrictedObligations: number
  readonly groups: readonly CoverageGroup[]
}

const DAY_MS = 86_400_000

/** A calendar date as a moment at midnight UTC. */
function atMidnight(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`)
}

/** Whole days from `from` to `to`, both calendar dates. Negative when `to` is earlier. Pure. */
export function daysBetween(from: string, to: string): number {
  return Math.round((atMidnight(to).getTime() - atMidnight(from).getTime()) / DAY_MS)
}

/** The earlier of two calendar dates. Text comparison is date comparison for `YYYY-MM-DD`. */
function earlier(a: string, b: string): string {
  return a <= b ? a : b
}

/** The last date `evidence` counts for `control` (§7.2). Pure. */
export function evidenceEndsOn(evidence: Pick<CoverageEvidenceInput, 'collectedOn' | 'expiresOn'>, control: Pick<CoverageControlInput, 'evidenceEveryMonths'>): string {
  return control.evidenceEveryMonths === null ? evidence.expiresOn : earlier(evidence.expiresOn, addMonths(atMidnight(evidence.collectedOn), control.evidenceEveryMonths))
}

/** Current and not archived: superseded or archived evidence never counts. */
function eligible(evidence: CoverageEvidenceInput): boolean {
  return evidence.status === EVIDENCE_CURRENT_STATUS && !evidence.archived
}

/** True when `evidence` counts for `control` on `asAt` (§7.2). Pure. */
export function evidenceCounts(evidence: CoverageEvidenceInput, control: Pick<CoverageControlInput, 'evidenceEveryMonths'>, asAt: string): boolean {
  return eligible(evidence) && evidence.collectedOn <= asAt && asAt <= evidenceEndsOn(evidence, control)
}

/**
 * Splits text into runs of digits and runs of anything else, so "A.5.10"
 * sorts after "A.5.9". Pure.
 */
function naturalParts(text: string): readonly (string | number)[] {
  return (text.toLowerCase().match(/\d+|\D+/gu) ?? []).map((part) => (/^\d+$/u.test(part) ? Number(part) : part))
}

/** Natural order: digit runs compare as numbers, other runs as text. Pure. */
export function compareNatural(a: string, b: string): number {
  const left = naturalParts(a)
  const right = naturalParts(b)

  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const l = left[index]
    const r = right[index]

    if (l === r || l === undefined || r === undefined) {
      continue
    }

    if (typeof l === 'number' && typeof r === 'number') {
      return l - r
    }

    // A number before text, so "A.5" comes before "A.a".
    if (typeof l === 'number') {
      return -1
    }

    if (typeof r === 'number') {
      return 1
    }

    return l < r ? -1 : 1
  }

  return left.length - right.length || (a < b ? -1 : a > b ? 1 : 0)
}

/** Two nullable texts in natural order, with null last. */
function compareNullableNatural(a: string | null, b: string | null): number {
  if (a === null || b === null) {
    return a === b ? 0 : a === null ? 1 : -1
  }

  return compareNatural(a, b)
}

/** The key obligations group under: trimmed and case-folded, so "Annex A.5" and "annex a.5 " land together. Null for no group. */
export function groupKey(group: string | null): string | null {
  const trimmed = group?.trim() ?? ''

  return trimmed === '' ? null : trimmed.toLowerCase()
}

/** Applicability first (§7.1). Null: the obligation applies, and gets a readiness state. */
function applicabilityState(obligation: CoverageObligationInput, contractingEntity: string): CoverageState | null {
  if (obligation.status === OBLIGATION_NOT_APPLICABLE_STATUS) {
    return 'not_applicable'
  }

  if (!obligation.appliesTo.includes(contractingEntity)) {
    return 'not_for_entity'
  }

  return obligation.status === OBLIGATION_APPLIES_STATUS ? null : 'under_assessment'
}

interface ControlEvidenceIndex {
  readonly evidenceByControl: ReadonlyMap<string, readonly CoverageEvidenceInput[]>
}

/** A relevant control's coverage on the as-at date: the evidence that counts for it, latest end first. Pure. */
function controlCoverage(control: CoverageControlInput, index: ControlEvidenceIndex, asAt: string): ControlCoverage {
  const counting = (index.evidenceByControl.get(control.id) ?? [])
    .filter((evidence) => evidenceCounts(evidence, control, asAt))
    .map(
      (evidence): CountingEvidence => ({
        id: evidence.id,
        workspaceId: evidence.workspaceId,
        title: evidence.title,
        collectedOn: evidence.collectedOn,
        endsOn: evidenceEndsOn(evidence, control),
        periodStart: evidence.periodStart,
        periodEnd: evidence.periodEnd,
      }),
    )
    .sort((a, b) => (a.endsOn === b.endsOn ? compareNatural(a.title, b.title) : a.endsOn < b.endsOn ? 1 : -1))

  return {
    id: control.id,
    workspaceId: control.workspaceId,
    title: control.title,
    status: control.status,
    warnBeforeDays: control.warnBeforeDays ?? CONTROL_WARN_BEFORE_DAYS_DEFAULT,
    evidence: counting,
    latestEndsOn: counting[0]?.endsOn ?? null,
  }
}

/** True when some evidence counted for `control` at a date before `asAt`, though none counts now. Pure. */
function hadEvidence(control: CoverageControlInput, index: ControlEvidenceIndex, asAt: string): boolean {
  // Evidence collected on or before the as-at date counted from its collection date until its end; if none counts now, its end has passed.
  return (index.evidenceByControl.get(control.id) ?? []).some((evidence) => eligible(evidence) && evidence.collectedOn < asAt)
}

/** The readiness state of an obligation that applies (§7.3), from its relevant controls. The first that fits, top to bottom. Pure. */
function readinessState(
  relevant: readonly CoverageControlInput[],
  coverage: readonly ControlCoverage[],
  restrictedControls: number,
  index: ControlEvidenceIndex,
  asAt: string,
): CoverageState {
  const evidencedInPlace = coverage.filter((control) => control.status === CONTROL_IN_PLACE_STATUS && control.latestEndsOn !== null)

  if (evidencedInPlace.some((control) => control.latestEndsOn !== null && daysBetween(asAt, control.latestEndsOn) > control.warnBeforeDays)) {
    return 'met'
  }

  if (evidencedInPlace.length > 0) {
    return 'expiring_soon'
  }

  const inPlace = relevant.filter((control) => control.status === CONTROL_IN_PLACE_STATUS)

  if (inPlace.some((control) => hadEvidence(control, index, asAt))) {
    return 'evidence_expired'
  }

  if (inPlace.length > 0) {
    return 'no_evidence'
  }

  if (relevant.length > 0) {
    return 'control_not_in_place'
  }

  // A visible control that addresses it but is not relevant (retired, or for another entity) does not count.
  return restrictedControls > 0 ? 'cannot_confirm' : 'gap'
}

/** The relevant controls of each obligation (§7.3): they address it, list the entity, and are neither retired nor archived. */
function relevantControlsByObligation(input: CoverageInput): ReadonlyMap<string, readonly CoverageControlInput[]> {
  const controls = new Map(input.controls.map((control) => [control.id, control]))
  const byObligation = new Map<string, CoverageControlInput[]>()

  for (const link of input.addresses) {
    const control = controls.get(link.controlId)

    if (control === undefined || control.archived || control.status === CONTROL_RETIRED_STATUS || !control.appliesTo.includes(input.contractingEntity)) {
      continue
    }

    const list = byObligation.get(link.obligationId) ?? []

    if (!list.some((known) => known.id === control.id)) {
      list.push(control)
    }

    byObligation.set(link.obligationId, list)
  }

  return byObligation
}

function evidenceIndex(input: CoverageInput): ControlEvidenceIndex {
  const evidence = new Map(input.evidence.map((item) => [item.id, item]))
  const byControl = new Map<string, CoverageEvidenceInput[]>()

  for (const link of input.supports) {
    const item = evidence.get(link.evidenceId)

    if (item === undefined) {
      continue
    }

    const list = byControl.get(link.controlId) ?? []

    if (!list.some((known) => known.id === item.id)) {
      list.push(item)
    }

    byControl.set(link.controlId, list)
  }

  return { evidenceByControl: byControl }
}

function obligationCoverage(
  obligation: CoverageObligationInput,
  input: CoverageInput,
  relevantByObligation: ReadonlyMap<string, readonly CoverageControlInput[]>,
  index: ControlEvidenceIndex,
): ObligationCoverage {
  const base = {
    id: obligation.id,
    workspaceId: obligation.workspaceId,
    title: obligation.title,
    status: obligation.status,
    reference: obligation.reference,
    group: obligation.group?.trim() === '' ? null : (obligation.group?.trim() ?? null),
    applicabilityReason: obligation.applicabilityReason,
    restrictedControls: obligation.restrictedControls,
  }
  const applicability = applicabilityState(obligation, input.contractingEntity)

  if (applicability !== null) {
    return { ...base, state: applicability, needsWork: false, controls: [] }
  }

  const relevant = [...(relevantByObligation.get(obligation.id) ?? [])].sort((a, b) => compareNatural(a.title, b.title))
  const controls = relevant.map((control) => controlCoverage(control, index, input.asAt))

  return {
    ...base,
    state: readinessState(relevant, controls, obligation.restrictedControls, index, input.asAt),
    needsWork: relevant.some((control) => control.status === CONTROL_NEEDS_WORK_STATUS),
    controls,
  }
}

/** Obligations by reference in natural order; those with no reference last, then by title. */
function compareObligations(a: ObligationCoverage, b: ObligationCoverage): number {
  return compareNullableNatural(a.reference, b.reference) || compareNatural(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** Obligations in groups (§4.2), groups and obligations in natural order, with no group last. Pure. */
function grouped(obligations: readonly ObligationCoverage[]): readonly CoverageGroup[] {
  const groups = new Map<string | null, ObligationCoverage[]>()

  for (const obligation of [...obligations].sort(compareObligations)) {
    const key = groupKey(obligation.group)
    groups.set(key, [...(groups.get(key) ?? []), obligation])
  }

  return [...groups.entries()]
    .map(([, members]) => ({ name: members[0]?.group ?? null, obligations: members }))
    .sort((a, b) => compareNullableNatural(groupKey(a.name), groupKey(b.name)))
}

/** Every state at zero. */
function emptyCounts(): Record<CoverageState, number> {
  return {
    met: 0,
    expiring_soon: 0,
    evidence_expired: 0,
    no_evidence: 0,
    control_not_in_place: 0,
    cannot_confirm: 0,
    gap: 0,
    under_assessment: 0,
    not_for_entity: 0,
    not_applicable: 0,
  }
}

/**
 * The coverage of a framework's obligations for one contracting entity on
 * one date (§7). Archived obligations, controls and evidence never count.
 * Pure.
 */
export function computeCoverage(input: CoverageInput): Coverage {
  const relevantByObligation = relevantControlsByObligation(input)
  const index = evidenceIndex(input)
  const seen = new Set<string>()
  const obligations: ObligationCoverage[] = []

  for (const obligation of input.obligations) {
    if (obligation.archived || seen.has(obligation.id)) {
      continue
    }

    seen.add(obligation.id)
    obligations.push(obligationCoverage(obligation, input, relevantByObligation, index))
  }

  const counts = emptyCounts()

  for (const obligation of obligations) {
    counts[obligation.state] += 1
  }

  const blocking = obligations.filter((obligation) => !READY_STATES.has(obligation.state)).length + input.restrictedObligations

  return {
    contractingEntity: input.contractingEntity,
    asAt: input.asAt,
    verdict: { ready: blocking === 0, blocking },
    counts,
    restrictedObligations: input.restrictedObligations,
    groups: grouped(obligations),
  }
}
