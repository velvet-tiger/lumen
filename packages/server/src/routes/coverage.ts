import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS } from '../db/schema/contractingEntities.ts'
import type { Coverage, ObligationCoverage } from '../compliance/coverage.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { CoverageRefusal, CoverageService, FrameworkCoverage } from '../services/coverage.ts'
import type { RecordCaller } from '../services/records.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * The coverage route: a thin adapter over `services/coverage.ts` (VEL-567,
 * decision 131).
 *
 *   GET /v1/workspaces/:slug/records/:id/coverage   `contractingEntity`, `asAt` (YYYY-MM-DD)
 *
 * `:id` is a Framework. `contractingEntity` may be left out when the
 * instance has exactly one current entry; `asAt` defaults to today in UTC.
 * Like the record routes: a live session or a key, and no caching. A
 * workspace or framework the caller cannot reach answers 404. A record the
 * caller cannot reach is only counted, never shown.
 */

const COVERAGE_PATH = `${WORKSPACES_PATH}/:slug/records/:id/coverage`

export interface CoverageRouteDependencies extends SessionCheckDependencies {
  readonly coverage: CoverageService
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const COVERAGE_REFUSAL_STATUSES = {
  not_found: 404,
  invalid_input: 400,
  archived: 409,
  framework_retired: 409,
  unknown_contracting_entity: 422,
  contracting_entity_required: 422,
  too_large: 422,
} as const satisfies Record<CoverageRefusal, number>

/** Codes the coverage route answers with besides the service's refusals. Exported for the UI messages test. */
export const COVERAGE_ROUTE_ERRORS = ['invalid_request'] as const

const querySchema = z
  .object({
    // The service checks the key's shape and refuses a bad one as `invalid_input`.
    contractingEntity: z.string().min(1).max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS).optional(),
    asAt: z.string().min(1).max(20).optional(),
  })
  .strict()

function refusal(c: Context, reason: CoverageRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, COVERAGE_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** One obligation as JSON, field by field, so nothing the service did not mean to show can slip out. */
function obligationJson(obligation: ObligationCoverage) {
  return {
    id: obligation.id,
    workspaceId: obligation.workspaceId,
    title: obligation.title,
    status: obligation.status,
    reference: obligation.reference,
    group: obligation.group,
    applicabilityReason: obligation.applicabilityReason,
    state: obligation.state,
    needsWork: obligation.needsWork,
    restrictedControls: obligation.restrictedControls,
    controls: obligation.controls.map((control) => ({
      id: control.id,
      workspaceId: control.workspaceId,
      title: control.title,
      status: control.status,
      warnBeforeDays: control.warnBeforeDays,
      latestEndsOn: control.latestEndsOn,
      evidence: control.evidence.map((item) => ({
        id: item.id,
        workspaceId: item.workspaceId,
        title: item.title,
        collectedOn: item.collectedOn,
        endsOn: item.endsOn,
        periodStart: item.periodStart,
        periodEnd: item.periodEnd,
      })),
    })),
  }
}

function coverageJson(coverage: Coverage) {
  return {
    asAt: coverage.asAt,
    verdict: coverage.verdict,
    counts: coverage.counts,
    restrictedObligations: coverage.restrictedObligations,
    groups: coverage.groups.map((group) => ({ name: group.name, obligations: group.obligations.map(obligationJson) })),
  }
}

/** The answer as JSON. Exported for the UI's API types to follow. */
export function frameworkCoverageJson(value: FrameworkCoverage) {
  return {
    framework: value.framework,
    contractingEntity: value.contractingEntity,
    contractingEntities: value.contractingEntities,
    workspaces: value.workspaces,
    coverage: coverageJson(value.coverage),
  }
}

export function coverageRoutes(dependencies: CoverageRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  routes.use(`${COVERAGE_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(COVERAGE_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))
    const id = idSchema.safeParse(c.req.param('id'))

    if (!slug.success || !id.success) {
      return refusal(c, 'not_found')
    }

    const params = new URL(c.req.url).searchParams
    const query = querySchema.safeParse(Object.fromEntries(params))

    // A parameter given twice would lose all but one value to Object.fromEntries.
    if (!query.success || [...params.keys()].length !== new Set(params.keys()).size) {
      return invalidRequest(c)
    }

    const input = {
      ...(query.data.contractingEntity === undefined ? {} : { contractingEntity: query.data.contractingEntity }),
      ...(query.data.asAt === undefined ? {} : { asAt: query.data.asAt }),
    }
    const outcome = await dependencies.coverage.forFramework(caller(c), slug.data, id.data, input)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json(frameworkCoverageJson(outcome.value), 200)
  })

  return routes
}
