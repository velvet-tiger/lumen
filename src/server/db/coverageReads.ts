import { and, asc, eq, inArray } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { recordColumns } from './recordReads.ts'
import type { RecordRow } from './recordReads.ts'
import { record, recordLink } from './schema/index.ts'
import { farEndNotHiddenInScope, linksIntoAny, withinScope } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads for the coverage view (VEL-567, decision 131): the links of one kind
 * into several visible records, and the records at their sources. Links are
 * read under the scope module's `linksIntoAny` exception, so a source the
 * caller cannot reach gives its id, type and workspace only, and the service
 * counts it as a restricted reference. Records are read with `withinScope`.
 * Changes nothing.
 */

/** A link into a visible record, with its source's id and workspace. Never the source's title, status or fields. */
export interface LinkIntoRow {
  readonly sourceId: string
  readonly sourceWorkspaceId: string
  readonly targetId: string
}

/**
 * The links of `kind` from records of `sourceType` into any of `targets`,
 * oldest first. A source hidden from the caller in a workspace they reach,
 * such as a draft a viewer cannot see, is left out (ADR-0011). At most
 * `limit` rows: the caller asks for one more than it allows, to tell a full
 * answer from a cut one.
 */
export async function listLinksInto(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  targets: readonly VisibleRecord[],
  link: { readonly kind: string; readonly sourceType: string },
  limit: number,
): Promise<readonly LinkIntoRow[]> {
  if (targets.length === 0) {
    return []
  }

  return db
    .select({ sourceId: recordLink.sourceId, sourceWorkspaceId: record.workspaceId, targetId: recordLink.targetId })
    .from(recordLink)
    .innerJoin(record, eq(record.id, recordLink.sourceId))
    .where(and(linksIntoAny(scope, targets), eq(recordLink.kind, link.kind), eq(record.type, link.sourceType), farEndNotHiddenInScope(scope)))
    .orderBy(asc(recordLink.createdAt), asc(recordLink.id))
    .limit(limit)
}

/** The records with these ids the caller's scope reaches, archived ones included. Any other id is left out. */
export async function listRecordsInScope(db: DatabaseExecutor, scope: WorkspaceScope, recordIds: readonly string[]): Promise<readonly RecordRow[]> {
  if (recordIds.length === 0) {
    return []
  }

  return db
    .select(recordColumns)
    .from(record)
    .where(and(withinScope(scope, record), inArray(record.id, [...new Set(recordIds)])))
}
