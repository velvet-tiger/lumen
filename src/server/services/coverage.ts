import { z } from 'zod'

import { computeCoverage } from '../compliance/coverage.ts'
import type { Coverage, CoverageControlInput, CoverageEvidenceInput, CoverageObligationInput } from '../compliance/coverage.ts'
import type { Database } from '../db/connection.ts'
import { findContractingEntitiesByKey, listContractingEntities } from '../db/contractingEntityReads.ts'
import { countRestrictedLinksInto, listCoverageRecords, listReadableLinksInto } from '../db/coverageReads.ts'
import type { CoverageRecordRow, LinkIntoRow, LinkKind } from '../db/coverageReads.ts'
import { findRecord } from '../db/recordReads.ts'
import type { RecordRow } from '../db/recordReads.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import { ADDRESSES_LINK_KIND, CONTROL_RECORD_TYPE, CONTROL_WARN_BEFORE_FIELD, CONTROL_EVIDENCE_EVERY_FIELD } from '../records/controlType.ts'
import { EVIDENCE_RECORD_TYPE, SUPPORTS_LINK_KIND } from '../records/evidenceType.ts'
import { APPLIES_TO_FIELD, FRAMEWORK_RECORD_TYPE, FRAMEWORK_RETIRED_STATUS } from '../records/frameworkType.ts'
import { APPLICABILITY_REASON_FIELD, OBLIGATION_RECORD_TYPE, PART_OF_LINK_KIND } from '../records/obligationType.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { calendarDate } from '../records/reviewDate.ts'
import { contractingEntityKeySchema } from '../records/contractingEntityKeys.ts'
import { isStorableId, storableDateSchema } from '../records/textRules.ts'
import type { RecordCaller } from './records.ts'

/**
 * The coverage view (compliance design §7, decision 131): how ready one
 * Framework's obligations are for one contracting entity on one date. Knows
 * nothing about HTTP: the REST route, the MCP tool and the UI share it.
 *
 * It starts from a Framework the caller can see, then follows links into it
 * in every workspace the caller reaches: Obligations by "Part of", their
 * Controls by "Addresses", and the Controls' Evidence by "Supports". A record
 * at a link's source that the caller cannot reach is a restricted reference
 * (decision 30): it is counted, never read. Archived records never count.
 * The rules themselves are the pure `computeCoverage`.
 *
 * Reads are bounded. Past a bound the answer is `too_large`, never a cut
 * coverage, which would show a false verdict.
 */

/**
 * How much coverage reads. Only links from records the caller can read count
 * towards a bound: restricted references are counted per obligation in SQL,
 * so another workspace cannot push a framework past a bound.
 */
export interface CoverageLimits {
  /** The most obligations one framework may have for its coverage to be worked out. */
  readonly obligations: number
  /** The most "Addresses" links into those obligations. */
  readonly controlLinks: number
  /** The most "Supports" links into those controls. */
  readonly evidenceLinks: number
}

export const COVERAGE_LIMITS: CoverageLimits = { obligations: 2_000, controlLinks: 10_000, evidenceLinks: 20_000 }

export type CoverageRefusal =
  /** No such workspace or record, one the caller cannot reach, a record that is not a Framework, or an instance without the compliance types. */
  | 'not_found'
  /** The contracting entity or the as-at date is malformed. `issues` says which. */
  | 'invalid_input'
  /** The framework is archived. */
  | 'archived'
  /** The framework is retired, so it has no coverage (§7). */
  | 'framework_retired'
  /** The contracting entity names no entry, or an archived one. */
  | 'unknown_contracting_entity'
  /** The instance has more than one contracting entity, and none was named. */
  | 'contracting_entity_required'
  /** The framework has more obligations, controls or evidence than the coverage reads. */
  | 'too_large'

type Refused = { readonly kind: 'refused'; readonly refusal: CoverageRefusal; readonly issues: readonly RecordIssue[] }

export type CoverageOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

export interface CoverageInput {
  /** The contracting entity's key. Left out: the one current entity, when there is exactly one. */
  readonly contractingEntity?: string
  /** `YYYY-MM-DD`. Left out: today in UTC. */
  readonly asAt?: string
}

export interface CoverageWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
}

export interface FrameworkCoverage {
  readonly framework: { readonly id: string; readonly title: string; readonly status: string; readonly workspaceId: string }
  readonly contractingEntity: { readonly key: string; readonly name: string }
  /** Every current contracting entity, for a picker. */
  readonly contractingEntities: readonly { readonly key: string; readonly name: string }[]
  /** The workspaces of the records in `coverage`, so a reader can link to each. */
  readonly workspaces: readonly CoverageWorkspace[]
  readonly coverage: Coverage
}

export interface CoverageServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly now: () => Date
  /** Tests pass small bounds to reach them. */
  readonly limits: CoverageLimits
}

export interface CoverageService {
  readonly forFramework: (caller: RecordCaller, workspaceSlug: string, frameworkId: string, input?: CoverageInput) => Promise<CoverageOutcome<FrameworkCoverage>>
}

/** Thrown when a stored compliance record's fields do not have the shape its type writes. A bug or a missing data migration. */
export class StoredComplianceRecordError extends Error {
  override readonly name = 'StoredComplianceRecordError'
}

function refused(refusal: CoverageRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

const inputSchema = z
  .object({
    contractingEntity: contractingEntityKeySchema.optional(),
    asAt: storableDateSchema.optional(),
  })
  .strict()

/** What coverage reads of an Obligation's fields. Extra fields are dropped. */
const obligationFieldsSchema = z.object({
  [APPLIES_TO_FIELD]: z.array(z.string()),
  reference: z.string().optional(),
  group: z.string().optional(),
  [APPLICABILITY_REASON_FIELD]: z.string().optional(),
})

const controlFieldsSchema = z.object({
  [APPLIES_TO_FIELD]: z.array(z.string()),
  [CONTROL_WARN_BEFORE_FIELD]: z.number().int().optional(),
  [CONTROL_EVIDENCE_EVERY_FIELD]: z.number().int().optional(),
})

const evidenceFieldsSchema = z.object({
  collectedOn: z.string(),
  expiresOn: z.string(),
  periodStart: z.string().optional(),
  periodEnd: z.string().optional(),
})

function storedFields<Output>(schema: z.ZodType<Output>, row: CoverageRecordRow): Output {
  const parsed = schema.safeParse(row.fields)

  if (!parsed.success) {
    throw new StoredComplianceRecordError(`Stored ${row.type} ${row.id} has fields coverage cannot read`, { cause: parsed.error })
  }

  return parsed.data
}

function obligationInput(row: CoverageRecordRow, restrictedControls: number): CoverageObligationInput {
  const fields = storedFields(obligationFieldsSchema, row)

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    status: row.status,
    // Coverage reads current records only.
    archived: false,
    reference: fields.reference ?? null,
    group: fields.group ?? null,
    appliesTo: fields.appliesTo,
    applicabilityReason: fields.applicabilityReason ?? null,
    restrictedControls,
  }
}

function controlInput(row: CoverageRecordRow): CoverageControlInput {
  const fields = storedFields(controlFieldsSchema, row)

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    status: row.status,
    // Coverage reads current records only.
    archived: false,
    appliesTo: fields.appliesTo,
    warnBeforeDays: fields.warnBeforeDays ?? null,
    evidenceEveryMonths: fields.evidenceEveryMonths ?? null,
  }
}

function evidenceInput(row: CoverageRecordRow): CoverageEvidenceInput {
  const fields = storedFields(evidenceFieldsSchema, row)

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    status: row.status,
    // Coverage reads current records only.
    archived: false,
    collectedOn: fields.collectedOn,
    expiresOn: fields.expiresOn,
    periodStart: fields.periodStart ?? null,
    periodEnd: fields.periodEnd ?? null,
  }
}

/** The contracting entity to judge for, or why not. */
async function chooseEntity(
  db: Database,
  key: string | undefined,
): Promise<CoverageOutcome<{ readonly chosen: { readonly key: string; readonly name: string }; readonly current: readonly { readonly key: string; readonly name: string }[] }>> {
  const current = (await listContractingEntities(db, false)).map((row) => ({ key: row.key, name: row.name }))

  if (key === undefined) {
    const [only] = current

    return current.length === 1 && only !== undefined
      ? { kind: 'ok', value: { chosen: only, current } }
      : refused('contracting_entity_required', [{ path: 'contractingEntity', message: 'Choose a contracting entity' }])
  }

  const [row] = await findContractingEntitiesByKey(db, [key])

  if (row === undefined || row.archivedAt !== null) {
    return refused('unknown_contracting_entity', [{ path: 'contractingEntity', message: 'Choose a current contracting entity from the list' }])
  }

  return { kind: 'ok', value: { chosen: { key: row.key, name: row.name }, current } }
}

/** One more than `max` rows, so a full answer is told from a cut one. Refuses when the read is over the bound. */
async function boundedLinks(
  read: (limit: number) => Promise<readonly LinkIntoRow[]>,
  max: number,
  what: string,
): Promise<CoverageOutcome<readonly LinkIntoRow[]>> {
  const rows = await read(max + 1)

  return rows.length > max ? refused('too_large', [{ path: 'framework', message: `Coverage reads at most ${max} ${what}` }]) : { kind: 'ok', value: rows }
}

/** The links of one kind into `targets` from records the caller can read, within `max`, and those records. */
async function readableSources(
  db: Database,
  scope: WorkspaceScope,
  targets: readonly { readonly id: string; readonly workspaceId: string; readonly ownerId: string | null }[],
  link: LinkKind,
  bound: { readonly max: number; readonly what: string },
): Promise<CoverageOutcome<{ readonly links: readonly LinkIntoRow[]; readonly records: readonly CoverageRecordRow[] }>> {
  const links = await boundedLinks((limit) => listReadableLinksInto(db, scope, targets, link, limit), bound.max, bound.what)

  if (links.kind === 'refused') {
    return links
  }

  const records = await listCoverageRecords(
    db,
    scope,
    links.value.map((row) => row.sourceId),
  )
  // A source archived between the two reads drops out of both.
  const ids = new Set(records.map((row) => row.id))

  return { kind: 'ok', value: { links: links.value.filter((row) => ids.has(row.sourceId)), records } }
}

/** The Framework itself, reached through the caller's scope, or why its coverage is refused. */
async function reachFramework(
  dependencies: CoverageServiceDependencies,
  scope: WorkspaceScope,
  workspaceSlug: string,
  frameworkId: string,
): Promise<CoverageOutcome<RecordRow>> {
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null || !isStorableId(frameworkId) || dependencies.registry.find(FRAMEWORK_RECORD_TYPE) === null) {
    return refused('not_found')
  }

  const framework = await findRecord(dependencies.db, scope, workspace.id, frameworkId)

  if (framework === null || framework.type !== FRAMEWORK_RECORD_TYPE) {
    return refused('not_found')
  }

  if (framework.archivedAt !== null) {
    return refused('archived')
  }

  return framework.status === FRAMEWORK_RETIRED_STATUS ? refused('framework_retired', [{ path: 'framework', message: 'A retired framework has no coverage' }]) : { kind: 'ok', value: framework }
}

async function forFramework(
  dependencies: CoverageServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  frameworkId: string,
  input: CoverageInput,
): Promise<CoverageOutcome<FrameworkCoverage>> {
  const { db } = dependencies
  const parsed = inputSchema.safeParse(input)

  if (!parsed.success) {
    return refused(
      'invalid_input',
      parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
    )
  }

  const scope = await loadWorkspaceScope(db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const framework = await reachFramework(dependencies, scope, workspaceSlug, frameworkId)

  if (framework.kind === 'refused') {
    return framework
  }

  const entity = await chooseEntity(db, parsed.data.contractingEntity)

  if (entity.kind === 'refused') {
    return entity
  }

  const { limits } = dependencies
  const partOfLink = { kind: PART_OF_LINK_KIND, sourceType: OBLIGATION_RECORD_TYPE }
  const addressesLink = { kind: ADDRESSES_LINK_KIND, sourceType: CONTROL_RECORD_TYPE }
  const obligations = await readableSources(db, scope, [framework.value], partOfLink, { max: limits.obligations, what: 'obligations' })

  if (obligations.kind === 'refused') {
    return obligations
  }

  const controls = await readableSources(db, scope, obligations.value.records, addressesLink, { max: limits.controlLinks, what: 'links from controls' })

  if (controls.kind === 'refused') {
    return controls
  }

  // Restricted evidence is never read and never counts, so only readable evidence is read.
  const evidence = await readableSources(
    db,
    scope,
    controls.value.records,
    { kind: SUPPORTS_LINK_KIND, sourceType: EVIDENCE_RECORD_TYPE },
    { max: limits.evidenceLinks, what: 'links from evidence' },
  )

  if (evidence.kind === 'refused') {
    return evidence
  }

  const restrictedObligations = await countRestrictedLinksInto(db, scope, [framework.value], partOfLink)
  const restrictedControls = await countRestrictedLinksInto(db, scope, obligations.value.records, addressesLink)

  const coverage = computeCoverage({
    contractingEntity: entity.value.chosen.key,
    asAt: parsed.data.asAt ?? calendarDate(dependencies.now()),
    obligations: obligations.value.records.map((row) => obligationInput(row, restrictedControls.get(row.id) ?? 0)),
    controls: controls.value.records.map(controlInput),
    evidence: evidence.value.records.map(evidenceInput),
    addresses: controls.value.links.map((link) => ({ controlId: link.sourceId, obligationId: link.targetId })),
    supports: evidence.value.links.map((link) => ({ evidenceId: link.sourceId, controlId: link.targetId })),
    restrictedObligations: restrictedObligations.get(framework.value.id) ?? 0,
  })

  const workspaceIds = new Set([framework.value, ...obligations.value.records, ...controls.value.records, ...evidence.value.records].map((row) => row.workspaceId))

  return {
    kind: 'ok',
    value: {
      framework: { id: framework.value.id, title: framework.value.title, status: framework.value.status, workspaceId: framework.value.workspaceId },
      contractingEntity: entity.value.chosen,
      contractingEntities: entity.value.current,
      workspaces: scope.workspaces.filter((candidate) => workspaceIds.has(candidate.id)).map((candidate) => ({ id: candidate.id, slug: candidate.slug, name: candidate.name })),
      coverage,
    },
  }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createCoverageService(dependencies: CoverageServiceDependencies): CoverageService {
  return {
    forFramework: (caller, workspaceSlug, frameworkId, input = {}) => forFramework(dependencies, caller, workspaceSlug, frameworkId, input),
  }
}
