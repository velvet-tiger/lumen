import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS } from '../../db/schema/contractingEntities.ts'
import { COVERAGE_STATES } from '../../compliance/coverage.ts'
import type { ObligationCoverage } from '../../compliance/coverage.ts'
import type { RecordIssue } from '../../records/recordRules.ts'
import type { CoverageRefusal, CoverageService, FrameworkCoverage } from '../../services/coverage.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'
import { recordIdArgument } from './recordAnswers.ts'

/**
 * `framework_coverage`: how ready one Framework's obligations are for one
 * contracting entity on one date, through the coverage service (VEL-567,
 * decision 131). The same read as `GET .../records/:id/coverage`. Records
 * the credential cannot reach are only counted, never shown.
 */

const FRAMEWORK_COVERAGE_TOOL = 'framework_coverage'

/** Words for the refusals an agent can act on. */
const REFUSAL_WORDS: Readonly<Record<CoverageRefusal, string>> = {
  not_found: 'No framework with that id is available to this credential in this workspace. records_list with type framework finds them.',
  invalid_input: 'Check contracting_entity and as_at (YYYY-MM-DD).',
  archived: 'The framework is archived. A person can restore it in Lumen.',
  framework_retired: 'A retired framework has no coverage.',
  unknown_contracting_entity: 'That is not a current contracting entity. contracting_entities_list lists them.',
  contracting_entity_required: 'This instance has more than one contracting entity. Pass contracting_entity; contracting_entities_list lists them.',
  too_large: 'The framework has more obligations, controls or evidence than coverage reads.',
}

const ARGUMENT_NAMES: Readonly<Record<string, string>> = { contractingEntity: 'contracting_entity', asAt: 'as_at' }

/** The tool error for a refusal: the code, its words, then each issue under the tool's argument names. Pure. */
function refusalText(refusal: CoverageRefusal, issues: readonly RecordIssue[]): string {
  const listed = issues.map((issue) => {
    const [first = '', ...rest] = issue.path.split('.')

    return `${[ARGUMENT_NAMES[first] ?? first, ...rest].join('.')}: ${issue.message}`
  })

  return [`${refusal}: ${REFUSAL_WORDS[refusal]}`, ...listed].join(' ')
}

/** One obligation, compact. Pure. */
function obligationAnswer(obligation: ObligationCoverage, slugs: ReadonlyMap<string, string>) {
  return {
    id: obligation.id,
    workspace: slugs.get(obligation.workspaceId) ?? null,
    reference: obligation.reference,
    title: obligation.title,
    state: obligation.state,
    needs_work: obligation.needsWork,
    restricted_controls: obligation.restrictedControls,
    reason: obligation.applicabilityReason,
    controls: obligation.controls.map((control) => ({
      id: control.id,
      workspace: slugs.get(control.workspaceId) ?? null,
      title: control.title,
      status: control.status,
      warn_before_days: control.warnBeforeDays,
      latest_ends_on: control.latestEndsOn,
      evidence: control.evidence.map((item) => ({
        id: item.id,
        title: item.title,
        collected_on: item.collectedOn,
        ends_on: item.endsOn,
        period: item.periodStart === null && item.periodEnd === null ? null : [item.periodStart, item.periodEnd],
      })),
    })),
  }
}

/** The whole answer, compact. Pure. */
function coverageAnswer(value: FrameworkCoverage) {
  const slugs = new Map(value.workspaces.map((workspace) => [workspace.id, workspace.slug]))
  const { coverage } = value

  return {
    framework: { id: value.framework.id, title: value.framework.title, status: value.framework.status },
    contracting_entity: value.contractingEntity.key,
    as_at: coverage.asAt,
    ready: coverage.verdict.ready,
    blocking: coverage.verdict.blocking,
    counts: Object.fromEntries(COVERAGE_STATES.filter((state) => coverage.counts[state] > 0).map((state) => [state, coverage.counts[state]])),
    restricted_obligations: coverage.restrictedObligations,
    groups: coverage.groups.map((group) => ({ group: group.name, obligations: group.obligations.map((obligation) => obligationAnswer(obligation, slugs)) })),
  }
}

export function frameworkCoverageTool(coverage: Pick<CoverageService, 'forFramework'>): McpTool {
  return defineMcpTool({
    name: FRAMEWORK_COVERAGE_TOOL,
    scope: 'workspace',
    title: 'Get a framework’s coverage',
    description:
      'Shows how ready a Framework is for an audit: each of its obligations (linked "Part of") with a state, by group in natural order of reference. not_applicable, not_for_entity and under_assessment say whether it applies to the contracting entity. One that applies is met, expiring_soon, evidence_expired, no_evidence, control_not_in_place, cannot_confirm or gap, from its controls (linked "Addresses") and their evidence (linked "Supports") on the as_at date. ready is true when every obligation is met, expiring_soon, not_applicable or not_for_entity. Records this credential cannot reach are only counted: restricted_controls on an obligation, restricted_obligations on the framework.',
    inputShape: {
      record_id: recordIdArgument.describe('The Framework’s id, from records_list with type framework.'),
      contracting_entity: z
        .string()
        .min(1)
        .max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS)
        .optional()
        .describe('A contracting entity’s key, from contracting_entities_list. May be left out when there is only one.'),
      as_at: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/u)
        .optional()
        .describe('The date to judge evidence on, YYYY-MM-DD, such as the last day of an audit period. Left out: today (UTC).'),
    },
    readOnly: true,
    run: async ({ caller, workspace }, args) => {
      const outcome = await coverage.forFramework(caller, workspace.slug, args.record_id, {
        ...(args.contracting_entity === undefined ? {} : { contractingEntity: args.contracting_entity }),
        ...(args.as_at === undefined ? {} : { asAt: args.as_at }),
      })

      if (outcome.kind === 'refused') {
        return { kind: 'refused', message: refusalText(outcome.refusal, outcome.issues) }
      }

      return { kind: 'ok', value: coverageAnswer(outcome.value) }
    },
  })
}
