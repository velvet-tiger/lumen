import type { CoverageState } from '../api/coverageApi.ts'
import { refusalMessage } from '../api/refusalMessages.ts'

/**
 * The words the coverage view shows: a label for each state (compliance
 * design §7), and what to say when the coverage route refuses. Pure, so the
 * server's tests can check them against the route.
 */

export const COVERAGE_STATE_LABELS: Readonly<Record<CoverageState, string>> = {
  met: 'Met',
  expiring_soon: 'Expiring soon',
  evidence_expired: 'Evidence expired',
  no_evidence: 'No evidence',
  control_not_in_place: 'Control not in place',
  cannot_confirm: 'Cannot confirm',
  gap: 'Gap',
  under_assessment: 'Under assessment',
  not_for_entity: 'Not for this contracting entity',
  not_applicable: 'Not applicable',
}

/** The tone of a state's badge: green when it counts towards ready, amber when it soon will not, red when it stops it. */
export const COVERAGE_STATE_TONES: Readonly<Record<CoverageState, 'success' | 'warning' | 'danger' | 'neutral'>> = {
  met: 'success',
  expiring_soon: 'warning',
  evidence_expired: 'danger',
  no_evidence: 'danger',
  control_not_in_place: 'danger',
  cannot_confirm: 'danger',
  gap: 'danger',
  under_assessment: 'danger',
  not_for_entity: 'neutral',
  not_applicable: 'neutral',
}

/** Each key is an `error` code from `packages/server/src/routes/coverage.ts`. Anything else falls back to the shared messages. */
const COVERAGE_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that framework. It may have been removed, or you may no longer have access.',
  invalid_input: 'Choose a contracting entity and a valid date.',
  invalid_request: 'Lumen could not read that request. Choose the contracting entity and date again.',
  archived: 'This framework is archived, so it has no coverage. Restore it first.',
  framework_retired: 'This framework is retired, so it has no coverage.',
  unknown_contracting_entity: 'That is not a current contracting entity. Choose another.',
  contracting_entity_required: 'Choose a contracting entity.',
  too_large: 'This framework has more obligations, controls or evidence than the coverage view can read at once.',
}

// A Map, so a code such as `constructor` cannot reach Object's prototype.
const COVERAGE_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(COVERAGE_MESSAGE_TABLE))

/** Every coverage code with its own message. */
export const KNOWN_COVERAGE_REFUSAL_CODES: readonly string[] = [...COVERAGE_MESSAGES.keys()]

export function coverageRefusalMessage(code: string): string {
  return COVERAGE_MESSAGES.get(code) ?? refusalMessage(code)
}
