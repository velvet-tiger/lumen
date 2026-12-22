import { and, asc, count, eq, inArray } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import type { RevisionExternalRef } from './revisionWrites.ts'
import { externalRef } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of `external_ref` (ADR-0026). Each read that a caller's request
 * makes takes its workspace condition from the scope module. The service
 * reaches the record through the scope first, so a reference on a record the
 * caller cannot read, such as a draft for a viewer, is never read. Changes
 * nothing.
 */

export type ExternalRefRow = typeof externalRef.$inferSelect

/** Oldest first, so the list does not move when a reference is refreshed. */
const inAddedOrder = [asc(externalRef.createdAt), asc(externalRef.id)] as const

/** A record's references, oldest first. */
export async function listExternalRefs(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, recordId: string): Promise<readonly ExternalRefRow[]> {
  return db
    .select()
    .from(externalRef)
    .where(and(withinScope(scope, externalRef, workspaceId), eq(externalRef.recordId, recordId)))
    .orderBy(...inAddedOrder)
}

/** The references on each of these records, oldest first. For list rows. */
export async function listExternalRefsOnRecords(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  workspaceId: string,
  recordIds: readonly string[],
): Promise<readonly ExternalRefRow[]> {
  if (recordIds.length === 0) {
    return []
  }

  return db
    .select()
    .from(externalRef)
    .where(and(withinScope(scope, externalRef, workspaceId), inArray(externalRef.recordId, [...recordIds])))
    .orderBy(...inAddedOrder)
}

/** One reference on the record, or null. */
export async function findExternalRef(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly refId: string },
): Promise<ExternalRefRow | null> {
  const [row] = await db
    .select()
    .from(externalRef)
    .where(and(withinScope(scope, externalRef, target.workspaceId), eq(externalRef.recordId, target.recordId), eq(externalRef.id, target.refId)))

  return row ?? null
}

/** How many references the record has. Inside a write's transaction, after the record is locked. */
export async function countExternalRefs(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, recordId: string): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(externalRef)
    .where(and(withinScope(scope, externalRef, workspaceId), eq(externalRef.recordId, recordId)))

  return row?.total ?? 0
}

/**
 * The record's references as a revision keeps them: by the name each has
 * now, oldest first. Only inside a write that has already reached and locked
 * the record, in its transaction, so the copy matches what the write left.
 * It has no scope, as the operator's conversion has none.
 */
export async function externalRefsForRevision(tx: DatabaseExecutor, recordId: string): Promise<readonly RevisionExternalRef[]> {
  return tx
    .select({ provider: externalRef.provider, objectType: externalRef.objectType, externalId: externalRef.externalId, displayName: externalRef.displayName })
    .from(externalRef)
    .where(eq(externalRef.recordId, recordId))
    .orderBy(...inAddedOrder)
}
