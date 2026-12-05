import { and, eq, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, recordRevision, workspace } from './schema/index.ts'

/**
 * Writes and reads for removing one revision's content (VEL-578, ADR-0021).
 * Platform admins only: the callers have checked that inside the same
 * transaction. Nothing here reads the content, so an admin never sees it.
 */

export interface RevisionRedactionTarget {
  readonly workspaceId: string
  readonly currentRevision: number
  readonly redactedAt: Date | null
}

/**
 * Locks the record and reads the revision's redaction state, both in
 * `workspaceSlug`. Locking the record makes an edit of it wait, so the current
 * revision read here holds until the transaction ends. Null when the
 * workspace, the record or the revision is absent. Reads only.
 */
export async function lockRevisionForRedaction(
  tx: DatabaseExecutor,
  target: { readonly workspaceSlug: string; readonly recordId: string; readonly revision: number },
): Promise<RevisionRedactionTarget | null> {
  const [found] = await tx
    .select({ workspaceId: workspace.id, currentRevision: record.revision })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(eq(workspace.slug, target.workspaceSlug), eq(record.id, target.recordId)))
    .for('update', { of: record })
    .limit(1)

  if (found === undefined) {
    return null
  }

  const [revision] = await tx
    .select({ redactedAt: recordRevision.redactedAt })
    .from(recordRevision)
    .where(
      and(
        eq(recordRevision.recordId, target.recordId),
        eq(recordRevision.workspaceId, found.workspaceId),
        eq(recordRevision.revision, target.revision),
      ),
    )
    .limit(1)

  if (revision === undefined) {
    return null
  }

  return { workspaceId: found.workspaceId, currentRevision: found.currentRevision, redactedAt: revision.redactedAt }
}

/**
 * Removes the content of one revision through the database function
 * (migration 0029), which sets the placeholders and the redaction columns.
 * Pass the transaction that also writes the audit entry.
 */
export async function removeRevisionContent(
  tx: DatabaseExecutor,
  target: { readonly workspaceId: string; readonly recordId: string; readonly revision: number },
  redaction: { readonly accountId: string; readonly at: Date },
): Promise<void> {
  await tx.execute(
    sql`select public.redact_record_revision(${target.recordId}, ${target.workspaceId}, ${target.revision}, ${redaction.accountId}, ${redaction.at.toISOString()}::timestamptz)`,
  )
}
