import { and, eq } from 'drizzle-orm'

import type { AttachmentRow } from './attachmentReads.ts'
import type { DatabaseExecutor } from './connection.ts'
import { attachment, record } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Writes to the `attachment` table (ADR-0023). Pass the transaction that also
 * writes the audit entry, so both commit or neither does. The object in
 * storage is written before the insert and deleted after the delete, outside
 * the transaction (`services/attachments.ts`).
 */

export type NewAttachmentRow = typeof attachment.$inferInsert

export async function insertAttachment(tx: DatabaseExecutor, values: NewAttachmentRow): Promise<AttachmentRow> {
  const [row] = await tx.insert(attachment).values(values).returning()

  if (row === undefined) {
    throw new Error(`Inserting attachment ${values.id} returned no row`)
  }

  return row
}

export interface AttachmentOnRecord {
  readonly workspaceId: string
  readonly recordId: string
  readonly attachmentId: string
}

/** Deletes the attachment when it is on this record, in the caller's scope, and gives back the row deleted. Null, deleting nothing, otherwise. */
export async function deleteAttachmentFromRecord(tx: DatabaseExecutor, scope: WorkspaceScope, target: AttachmentOnRecord): Promise<AttachmentRow | null> {
  const [row] = await tx
    .delete(attachment)
    .where(and(withinScope(scope, attachment, target.workspaceId), eq(attachment.recordId, target.recordId), eq(attachment.id, target.attachmentId)))
    .returning()

  return row ?? null
}

/** What an attachment write re-checks on its record, held locked. */
export interface LockedAttachmentRecord {
  readonly archivedAt: Date | null
}

/**
 * Locks the record for share until the transaction ends, and reads whether it
 * is archived. An archive or a hard delete then waits for the attachment
 * write, and one that committed first is seen. Null when the scope does not
 * reach the record, or it is gone.
 */
export async function lockAttachmentRecordForShare(tx: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, recordId: string): Promise<LockedAttachmentRecord | null> {
  const [row] = await tx
    .select({ archivedAt: record.archivedAt })
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.id, recordId)))
    .for('share')

  return row ?? null
}
