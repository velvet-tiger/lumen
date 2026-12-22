import { and, asc, eq, inArray } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { attachment, user } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the `attachment` table (ADR-0023). Every read for a caller is
 * scoped with `withinScope`, and takes a record the caller has already read
 * through the scope, so an attachment on a record they cannot see, such as a
 * viewer's draft Page (ADR-0011), is never read.
 */

export type AttachmentRow = typeof attachment.$inferSelect

/** An attachment with the name of the account that uploaded it, null when the account is gone. */
export interface AttachmentWithUploaderRow {
  readonly attachment: AttachmentRow
  readonly uploaderName: string | null
}

/** A visible record's attachments, oldest first, at most `limit`. Changes nothing. */
export async function listAttachments(db: DatabaseExecutor, scope: WorkspaceScope, seen: VisibleRecord, limit: number): Promise<readonly AttachmentWithUploaderRow[]> {
  return db
    .select({ attachment, uploaderName: user.name })
    .from(attachment)
    .leftJoin(user, eq(user.id, attachment.actorAccountId))
    .where(and(withinScope(scope, attachment, seen.workspaceId), eq(attachment.recordId, seen.id)))
    .orderBy(asc(attachment.createdAt), asc(attachment.id))
    .limit(limit)
}

/** One attachment on a visible record, or null. Changes nothing. */
export async function findAttachment(db: DatabaseExecutor, scope: WorkspaceScope, seen: VisibleRecord, attachmentId: string): Promise<AttachmentRow | null> {
  const [row] = await db
    .select()
    .from(attachment)
    .where(and(withinScope(scope, attachment, seen.workspaceId), eq(attachment.recordId, seen.id), eq(attachment.id, attachmentId)))
    .limit(1)

  return row ?? null
}

/**
 * Which of `storageKeys` an attachment row names, in any workspace. For the
 * orphan sweep only, which has no caller: the exception named in
 * `workspaceScope.ts`. Reads keys, nothing else.
 */
export async function listNamedStorageKeys(db: DatabaseExecutor, storageKeys: readonly string[]): Promise<ReadonlySet<string>> {
  if (storageKeys.length === 0) {
    return new Set()
  }

  const rows = await db.select({ storageKey: attachment.storageKey }).from(attachment).where(inArray(attachment.storageKey, [...storageKeys]))

  return new Set(rows.map((row) => row.storageKey))
}

/** The name of the account an attachment was uploaded for, or null when it is gone. Changes nothing. */
export async function findUploaderName(db: DatabaseExecutor, accountId: string | null): Promise<string | null> {
  if (accountId === null) {
    return null
  }

  const [row] = await db.select({ name: user.name }).from(user).where(eq(user.id, accountId)).limit(1)

  return row?.name ?? null
}
