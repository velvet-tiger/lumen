import { and, eq, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import type { ExternalRefRow } from './externalRefReads.ts'
import { externalRef } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to `external_ref` (ADR-0026). Adding and removing a reference runs
 * in the transaction that raises the record's revision and writes its audit
 * entry. A refresh changes only the snapshot, outside any record write.
 */

export type NewExternalRefRow = typeof externalRef.$inferInsert

/** Inserts a reference. Null, inserting nothing, when the record already points at the same item. */
export async function insertExternalRef(tx: DatabaseExecutor, values: NewExternalRefRow): Promise<ExternalRefRow | null> {
  const [row] = await tx
    .insert(externalRef)
    .values(values)
    .onConflictDoNothing({ target: [externalRef.recordId, externalRef.provider, externalRef.objectType, externalRef.externalId] })
    .returning()

  return row ?? null
}

/** Deletes one reference on the record, and gives back the row deleted. Null when there is none. */
export async function deleteExternalRef(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly refId: string },
): Promise<ExternalRefRow | null> {
  const [row] = await tx
    .delete(externalRef)
    .where(and(withinScope(scope, externalRef, target.workspaceId), eq(externalRef.recordId, target.recordId), eq(externalRef.id, target.refId)))
    .returning()

  return row ?? null
}

/** What a refresh may change. */
export type ExternalRefRefresh =
  | {
      readonly kind: 'found'
      readonly displayName: string
      readonly summary: string | null
      readonly status: string | null
      readonly url: string
      readonly at: Date
    }
  /** The provider says the item is gone. The first time sets `gone_at`; a later one keeps it. */
  | { readonly kind: 'gone'; readonly at: Date }

/** Applies a refresh to one reference, and gives back the row. Null when the reference is gone from Lumen. */
export async function refreshExternalRef(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly refId: string },
  refresh: ExternalRefRefresh,
): Promise<ExternalRefRow | null> {
  const where = and(withinScope(scope, externalRef, target.workspaceId), eq(externalRef.recordId, target.recordId), eq(externalRef.id, target.refId))

  if (refresh.kind === 'gone') {
    const [row] = await db
      .update(externalRef)
      .set({ goneAt: sql`coalesce(${externalRef.goneAt}, ${refresh.at.toISOString()}::timestamptz)` })
      .where(where)
      .returning()

    return row ?? null
  }

  // The item is there now, so it is no longer gone, even if an earlier refresh found it missing.
  // The source stays as stored: the provider checked it matches before reading.
  const [row] = await db
    .update(externalRef)
    .set({ displayName: refresh.displayName, summary: refresh.summary, status: refresh.status, url: refresh.url, refreshedAt: refresh.at, goneAt: null })
    .where(where)
    .returning()

  return row ?? null
}
