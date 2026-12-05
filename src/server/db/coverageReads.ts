import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, recordLink } from './schema/index.ts'
import { farEndOutsideScope, linksIntoAny, withinScope } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads for the coverage view (VEL-567, decision 131): the links of one kind
 * into several visible records, split into those from records the caller can
 * read and a count of those from records they cannot, and the readable
 * records at their sources. Archived readable sources never count, so they
 * are left out in SQL. Restricted sources are counted archived or not. Links are read under the scope module's `linksIntoAny`
 * exception; a source the caller cannot reach gives nothing but a count.
 * Changes nothing.
 */

/** A link into a visible record from a record the caller can read. */
export interface LinkIntoRow {
  readonly sourceId: string
  readonly targetId: string
}

export interface LinkKind {
  readonly kind: string
  readonly sourceType: string
}

function linkConditions(scope: WorkspaceScope, targets: readonly VisibleRecord[], link: LinkKind) {
  return and(linksIntoAny(scope, targets), eq(recordLink.kind, link.kind), eq(record.type, link.sourceType))
}

/**
 * The links of `kind` from current records of `sourceType` the caller can
 * read into any of `targets`, oldest first. At most `limit` rows: the caller
 * asks for one more than it allows, to tell a full answer from a cut one.
 */
export async function listReadableLinksInto(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  targets: readonly VisibleRecord[],
  link: LinkKind,
  limit: number,
): Promise<readonly LinkIntoRow[]> {
  if (targets.length === 0) {
    return []
  }

  return db
    .select({ sourceId: recordLink.sourceId, targetId: recordLink.targetId })
    .from(recordLink)
    .innerJoin(record, eq(record.id, recordLink.sourceId))
    .where(and(linkConditions(scope, targets, link), withinScope(scope, record), isNull(record.archivedAt)))
    .orderBy(asc(recordLink.createdAt), asc(recordLink.id))
    .limit(limit)
}

/**
 * How many links of `kind` from records of `sourceType` in workspaces the
 * caller cannot reach point at each of `targets`. A target with none is left
 * out. One row per target, so the answer is bounded by the targets, not by
 * what another workspace links. Archived sources count too: a restricted
 * reference carries no archive state (ADR-0008, decision 30), so the count
 * must not tell whether a record the caller cannot reach is archived.
 */
export async function countRestrictedLinksInto(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  targets: readonly VisibleRecord[],
  link: LinkKind,
): Promise<ReadonlyMap<string, number>> {
  if (targets.length === 0) {
    return new Map()
  }

  const rows = await db
    .select({ targetId: recordLink.targetId, links: count() })
    .from(recordLink)
    .innerJoin(record, eq(record.id, recordLink.sourceId))
    .where(and(linkConditions(scope, targets, link), farEndOutsideScope(scope)))
    .groupBy(recordLink.targetId)

  return new Map(rows.map((row) => [row.targetId, row.links]))
}

/** The columns coverage reads of a record. Never the body, which may be large. */
const coverageColumns = {
  id: record.id,
  workspaceId: record.workspaceId,
  ownerId: record.ownerId,
  type: record.type,
  title: record.title,
  status: record.status,
  fields: record.fields,
}

export type CoverageRecordRow = Readonly<Awaited<ReturnType<typeof selectCoverageRecords>>[number]>

function selectCoverageRecords(db: DatabaseExecutor, scope: WorkspaceScope, ids: readonly string[]) {
  return db
    .select(coverageColumns)
    .from(record)
    .where(and(withinScope(scope, record), isNull(record.archivedAt), inArray(record.id, ids)))
}

/** The current records with these ids the caller's scope reaches. Any other id is left out. */
export async function listCoverageRecords(db: DatabaseExecutor, scope: WorkspaceScope, recordIds: readonly string[]): Promise<readonly CoverageRecordRow[]> {
  return recordIds.length === 0 ? [] : selectCoverageRecords(db, scope, [...new Set(recordIds)])
}
