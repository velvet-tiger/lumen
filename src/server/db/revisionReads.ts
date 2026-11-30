import { and, count, desc, eq, lt, not, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, recordRevision, user, workspaceApiKey } from './schema/index.ts'
import { revisionEditorOnlyForViewer, withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of a record's revisions (ADR-0013). Each read joins the revision to
 * its record and takes both workspace conditions from the scope module, so a
 * revision of a record the caller cannot read is never read. A viewer never
 * reads a revision made while the record was in an editor-only status, such
 * as a draft Page (ADR-0011): the condition is part of the same statement.
 *
 * The actor's name is read from their account now, not stored: no account
 * details are copied into history. Changes nothing.
 */

export type RevisionRow = typeof recordRevision.$inferSelect

/** A revision with its actor's account name, or null when the account is gone or there was none. */
export interface RevisionWithActorRow {
  readonly revision: RevisionRow
  readonly actorName: string | null
}

export interface RevisionPageQuery {
  readonly workspaceId: string
  readonly recordId: string
  /** Only revisions older than this one. Null: from the newest. */
  readonly before: number | null
  readonly limit: number
}

/** The revisions of this record the caller may see. Matches nothing unless the record itself is in their scope. */
function visibleRevisionsOf(scope: WorkspaceScope, workspaceId: string, recordId: string): SQL | undefined {
  return and(
    withinScope(scope, recordRevision, workspaceId),
    withinScope(scope, record, workspaceId),
    eq(recordRevision.recordId, recordId),
    not(revisionEditorOnlyForViewer(scope)),
  )
}

/**
 * The name shown for a revision's actor: the account's name now, or the key's
 * name when a workspace API key made the change (LIT-36). Null for neither.
 */
const actorNameOf = sql<string | null>`coalesce(${user.name}, ${workspaceApiKey.name})`

/** The revision joined to its record, so the scope's record rules apply to it. */
const onItsRecord = and(eq(record.id, recordRevision.recordId), eq(record.workspaceId, recordRevision.workspaceId))

/** A page of a record's revisions the caller may see, newest first. */
export async function listRevisions(db: DatabaseExecutor, scope: WorkspaceScope, query: RevisionPageQuery): Promise<readonly RevisionWithActorRow[]> {
  return db
    .select({ revision: recordRevision, actorName: actorNameOf })
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .leftJoin(user, eq(user.id, recordRevision.actorAccountId))
    .leftJoin(workspaceApiKey, eq(workspaceApiKey.id, recordRevision.actorCredentialId))
    .where(and(visibleRevisionsOf(scope, query.workspaceId, query.recordId), query.before === null ? undefined : lt(recordRevision.revision, query.before)))
    .orderBy(desc(recordRevision.revision))
    .limit(query.limit)
}

/**
 * How many of a record's revisions the caller may not see: those a viewer
 * is kept from. Zero for anyone else, and when the record is out of scope.
 */
export async function countHiddenRevisions(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, recordId: string): Promise<number> {
  const [row] = await db
    .select({ hidden: count() })
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .where(
      and(
        withinScope(scope, recordRevision, workspaceId),
        withinScope(scope, record, workspaceId),
        eq(recordRevision.recordId, recordId),
        revisionEditorOnlyForViewer(scope),
      ),
    )

  return row?.hidden ?? 0
}

/** One revision of a record, if the caller may see it. */
export async function findRevision(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  target: { readonly workspaceId: string; readonly recordId: string; readonly revision: number },
): Promise<RevisionWithActorRow | null> {
  const [row] = await db
    .select({ revision: recordRevision, actorName: actorNameOf })
    .from(recordRevision)
    .innerJoin(record, onItsRecord)
    .leftJoin(user, eq(user.id, recordRevision.actorAccountId))
    .leftJoin(workspaceApiKey, eq(workspaceApiKey.id, recordRevision.actorCredentialId))
    .where(and(visibleRevisionsOf(scope, target.workspaceId, target.recordId), eq(recordRevision.revision, target.revision)))
    .limit(1)

  return row ?? null
}
