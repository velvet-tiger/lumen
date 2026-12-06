import { and, count, eq, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'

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

/** The columns a refresh sets. The same for one reference and for every reference to an item. Pure. */
function refreshChanges(refresh: ExternalRefRefresh): PgUpdateSetSource<typeof externalRef> {
  if (refresh.kind === 'gone') {
    // The first time sets `gone_at`; a later one keeps it.
    return { goneAt: sql`coalesce(${externalRef.goneAt}, ${refresh.at.toISOString()}::timestamptz)` }
  }

  // The item is there now, so it is no longer gone, even if an earlier refresh found it missing.
  // The source stays as stored: the provider checked it matches before reading.
  return { displayName: refresh.displayName, summary: refresh.summary, status: refresh.status, url: refresh.url, refreshedAt: refresh.at, goneAt: null }
}

/** Applies a refresh to one reference, and gives back the row. Null when the reference is gone from Lumen. */
export async function refreshExternalRef(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly refId: string },
  refresh: ExternalRefRefresh,
): Promise<ExternalRefRow | null> {
  const [row] = await db
    .update(externalRef)
    .set(refreshChanges(refresh))
    .where(and(withinScope(scope, externalRef, target.workspaceId), eq(externalRef.recordId, target.recordId), eq(externalRef.id, target.refId)))
    .returning()

  return row ?? null
}

/** One outside item, as the references in one workspace name it. */
export interface ExternalItemInWorkspace {
  readonly workspaceId: string
  readonly provider: string
  readonly objectType: string
  readonly externalId: string
  /** Where in the provider the item lives, such as a Kelpie workspace id. Only references with this source change. */
  readonly source: string
}

/**
 * Applies a refresh to every reference in one workspace to one outside item,
 * and gives back the rows changed (VEL-562). For the webhook refresh job,
 * which has no caller and so no scope: Kelpie's signed delivery named the
 * workspace. The workspace id is in the query, so no other workspace's
 * reference changes, and no record is read.
 */
export async function refreshExternalRefsOfItem(db: DatabaseExecutor, item: ExternalItemInWorkspace, refresh: ExternalRefRefresh): Promise<readonly ExternalRefRow[]> {
  return db
    .update(externalRef)
    .set(refreshChanges(refresh))
    .where(
      and(
        eq(externalRef.workspaceId, item.workspaceId),
        eq(externalRef.provider, item.provider),
        eq(externalRef.objectType, item.objectType),
        eq(externalRef.externalId, item.externalId),
        eq(externalRef.source, item.source),
      ),
    )
    .returning()
}

/** How many references in one workspace name one outside item. Reads only. For the webhook refresh job, which skips the provider when there are none. */
export async function countExternalRefsOfItem(db: DatabaseExecutor, item: ExternalItemInWorkspace): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(externalRef)
    .where(
      and(
        eq(externalRef.workspaceId, item.workspaceId),
        eq(externalRef.provider, item.provider),
        eq(externalRef.objectType, item.objectType),
        eq(externalRef.externalId, item.externalId),
        eq(externalRef.source, item.source),
      ),
    )

  return row?.total ?? 0
}
