import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The coverage route the UI uses (`packages/server/src/routes/coverage.ts`, VEL-567):
 * how ready one Framework's obligations are for one contracting entity on one
 * date. Records the caller cannot reach are only counted, never shown.
 */

/** The states an obligation can take, in the order the design lists them (compliance design §7). */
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

const calendarDate = z.iso.date()

const evidenceSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  title: z.string(),
  collectedOn: calendarDate,
  endsOn: calendarDate,
  periodStart: calendarDate.nullable(),
  periodEnd: calendarDate.nullable(),
})

const controlSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  title: z.string(),
  status: z.string().min(1),
  warnBeforeDays: z.number().int(),
  latestEndsOn: calendarDate.nullable(),
  evidence: z.array(evidenceSchema).readonly(),
})

const obligationSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  title: z.string(),
  status: z.string().min(1),
  reference: z.string().nullable(),
  group: z.string().nullable(),
  applicabilityReason: z.string().nullable(),
  state: z.enum(COVERAGE_STATES),
  needsWork: z.boolean(),
  restrictedControls: z.number().int().nonnegative(),
  controls: z.array(controlSchema).readonly(),
})

const count = z.number().int().nonnegative()

/** One count for each state. Written out, so a state missing from the answer fails the read. */
const countsSchema = z.object({
  met: count,
  expiring_soon: count,
  evidence_expired: count,
  no_evidence: count,
  control_not_in_place: count,
  cannot_confirm: count,
  gap: count,
  under_assessment: count,
  not_for_entity: count,
  not_applicable: count,
}) satisfies z.ZodType<Record<CoverageState, number>>

const entitySchema = z.object({ key: z.string().min(1), name: z.string().min(1) })

const frameworkCoverageSchema = z.object({
  framework: z.object({ id: z.string().min(1), title: z.string(), status: z.string().min(1), workspaceId: z.string().min(1) }),
  contractingEntity: entitySchema,
  contractingEntities: z.array(entitySchema).readonly(),
  workspaces: z.array(z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string() })).readonly(),
  coverage: z.object({
    asAt: calendarDate,
    verdict: z.object({ ready: z.boolean(), blocking: z.number().int().nonnegative() }),
    counts: countsSchema,
    restrictedObligations: z.number().int().nonnegative(),
    groups: z.array(z.object({ name: z.string().nullable(), obligations: z.array(obligationSchema).readonly() })).readonly(),
  }),
})

export type FrameworkCoverage = Readonly<z.infer<typeof frameworkCoverageSchema>>
export type CoverageObligation = FrameworkCoverage['coverage']['groups'][number]['obligations'][number]
export type CoverageControl = CoverageObligation['controls'][number]

export interface CoverageQuery {
  /** Null leaves it to the server, which accepts that only when the instance has one current entry. */
  readonly contractingEntity: string | null
  /** YYYY-MM-DD. Null means today, as the server reckons it. */
  readonly asAt: string | null
}

/** The path of the coverage read. Exported for the tests. */
export function coverageApiPath(workspaceSlug: string, frameworkId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/records/${encodeURIComponent(frameworkId)}/coverage`
}

export function fetchFrameworkCoverage(workspaceSlug: string, frameworkId: string, query: CoverageQuery, signal: AbortSignal): Promise<ApiResult<FrameworkCoverage>> {
  const params = new URLSearchParams()

  if (query.contractingEntity !== null) {
    params.set('contractingEntity', query.contractingEntity)
  }

  if (query.asAt !== null) {
    params.set('asAt', query.asAt)
  }

  const search = params.size === 0 ? '' : `?${params.toString()}`

  return callApiFor({ method: 'GET', url: `${coverageApiPath(workspaceSlug, frameworkId)}${search}`, signal }, frameworkCoverageSchema)
}
