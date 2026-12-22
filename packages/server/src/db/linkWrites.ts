import { and, eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import type { LinkRow } from './linkReads.ts'
import { record, recordLink } from './schema/index.ts'
import { linksTouching, withinScope } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to the `record_link` table. Pass the transaction that also writes
 * the audit entry, so both commit or neither does.
 */

export type NewLinkRow = typeof recordLink.$inferInsert

/** Inserts a link and gives back the row stored. A repeat or a missing end throws (`db/linkConstraints.ts`). */
export async function insertLink(tx: DatabaseExecutor, values: NewLinkRow): Promise<LinkRow> {
  const [row] = await tx.insert(recordLink).values(values).returning()

  if (row === undefined) {
    throw new Error(`Inserting link ${values.id} returned no row`)
  }

  return row
}

export interface LinkOnSource {
  /** The source record's workspace, which the link belongs to. */
  readonly workspaceId: string
  readonly sourceId: string
  readonly linkId: string
}

/** Deletes the link when it belongs to this source record, and gives back the row deleted. Null, deleting nothing, when it does not. */
export async function deleteLinkFromSource(tx: DatabaseExecutor, scope: WorkspaceScope, target: LinkOnSource): Promise<LinkRow | null> {
  const [row] = await tx
    .delete(recordLink)
    .where(and(withinScope(scope, recordLink, target.workspaceId), eq(recordLink.sourceId, target.sourceId), eq(recordLink.id, target.linkId)))
    .returning()

  return row ?? null
}

/** The target of a link a removal is about, held locked. */
export interface LockedLinkTarget {
  readonly targetId: string
  readonly targetWorkspaceId: string
  readonly targetArchivedAt: Date | null
}

/**
 * Locks the target of the link `linkId` from `source` for share until the
 * transaction ends, and reads its workspace and whether it is archived. Reads
 * under the scope module's link-end exception, so a target outside the scope
 * is locked too. The caller decides what of it to show. Null when `source`
 * makes no such link.
 */
export async function lockLinkTargetForShare(tx: DatabaseExecutor, scope: WorkspaceScope, source: VisibleRecord, linkId: string): Promise<LockedLinkTarget | null> {
  const [row] = await tx
    .select({ targetId: record.id, targetWorkspaceId: record.workspaceId, targetArchivedAt: record.archivedAt })
    .from(recordLink)
    .innerJoin(record, eq(record.id, recordLink.targetId))
    .where(and(linksTouching(scope, source), eq(recordLink.sourceId, source.id), eq(recordLink.id, linkId)))
    .for('share', { of: record })

  return row ?? null
}

/** What a link create re-checks on an end it holds locked. */
export interface LockedLinkEnd {
  readonly workspaceId: string
  readonly archivedAt: Date | null
}

/**
 * Locks a record for share until the transaction ends, and reads whether it
 * is archived. An archive, a restore or a hard delete of it then waits for
 * the link to commit, and one that committed first is seen. Null when the
 * scope does not reach it, or it is gone.
 */
export async function lockLinkEndForShare(tx: DatabaseExecutor, scope: WorkspaceScope, recordId: string): Promise<LockedLinkEnd | null> {
  const [row] = await tx
    .select({ workspaceId: record.workspaceId, archivedAt: record.archivedAt })
    .from(record)
    .where(and(withinScope(scope, record), eq(record.id, recordId)))
    .for('share')

  return row ?? null
}

/**
 * Locks a link's source record `for no key update` until the transaction ends
 * (VEL-608). A create of a link its type allows only once takes it before
 * counting the source's links. The lock conflicts with itself, so a second
 * such create from the same source waits for the first to commit, then counts
 * the link it made. It leaves the key-share locks that foreign key checks take
 * free, so an insert naming the record, such as a revision or a link to it,
 * neither waits nor deadlocks with it. A row lock, not a constraint, because
 * the limit depends on the target's type, which `record_link` does not hold.
 * Null when the scope does not reach the record, or it is gone.
 */
export async function lockLinkSourceForNoKeyUpdate(tx: DatabaseExecutor, scope: WorkspaceScope, recordId: string): Promise<LockedLinkEnd | null> {
  const [row] = await tx
    .select({ workspaceId: record.workspaceId, archivedAt: record.archivedAt })
    .from(record)
    .where(and(withinScope(scope, record), eq(record.id, recordId)))
    .for('no key update')

  return row ?? null
}
