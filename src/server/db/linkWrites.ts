import { and, eq } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import type { LinkRow } from './linkReads.ts'
import { record, recordLink } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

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
