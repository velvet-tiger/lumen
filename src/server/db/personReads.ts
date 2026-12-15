import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, user, workspace, workspaceMember } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'
import { ACTIVE_PERSON_STATUS } from '../records/personType.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'

/**
 * Reads for the Person rules (plan §3, §5.3). Each one says in its name what
 * it reads beyond the caller's own scope. Changes nothing.
 */

/** A Person in one workspace: what the rules need to check a manager. `manager` is a Person's id, or null. */
export interface WorkspacePersonLink {
  readonly id: string
  readonly archived: boolean
  readonly manager: string | null
}

/**
 * Every Person in this workspace, archived ones too. For a Person write the
 * caller has already been allowed to make there, under that workspace's
 * lock, so it reads the workspace itself rather than a caller's scope.
 */
export async function listWorkspacePersonLinks(db: DatabaseExecutor, workspaceId: string): Promise<readonly WorkspacePersonLink[]> {
  const rows = await db
    .select({ id: record.id, archivedAt: record.archivedAt, manager: sql<string | null>`${record.fields} ->> 'manager'` })
    .from(record)
    .where(and(eq(record.workspaceId, workspaceId), eq(record.type, PERSON_RECORD_TYPE)))

  return rows.map((row) => ({ id: row.id, archived: row.archivedAt !== null, manager: row.manager }))
}

/**
 * The id of the Person in this workspace, other than `exceptId`, whose work
 * email is this one, or null. Compared in lower case, as the unique index on
 * Person emails does. The same address may belong to a Person in another
 * workspace (ADR-0031).
 */
export async function findPersonIdByEmail(db: DatabaseExecutor, workspaceId: string, email: string, exceptId: string | null): Promise<string | null> {
  const [row] = await db
    .select({ id: record.id })
    .from(record)
    .where(
      and(
        eq(record.workspaceId, workspaceId),
        eq(record.type, PERSON_RECORD_TYPE),
        sql`lower(${record.fields} ->> 'email') = lower(${email})`,
        exceptId === null ? undefined : ne(record.id, exceptId),
      ),
    )
    .limit(1)

  return row?.id ?? null
}

/**
 * True when another Person, in any workspace, names this one as manager. For a
 * hard delete, which the manager reference would otherwise leave pointing at
 * nothing. A Person naming themselves does not count: deleting them removes both.
 */
export async function namesPersonAsManager(db: DatabaseExecutor, personId: string): Promise<boolean> {
  const rows = await db
    .select({ id: record.id })
    .from(record)
    .where(and(eq(record.type, PERSON_RECORD_TYPE), sql`${record.fields} ->> 'manager' = ${personId}`, ne(record.id, personId)))
    .limit(1)

  return rows.length > 0
}

/** A top-level field of a type that holds a Person's id, such as a Vendor's `reviewer`. */
export interface PersonFieldReference {
  readonly type: string
  readonly key: string
}

/**
 * True when a record of any type, in any workspace, names this Person in one
 * of `references`. For a hard delete, which would otherwise leave the field
 * pointing at nothing. Reads across workspaces, as `namesPersonAsManager` does,
 * and answers only yes or no. Changes nothing.
 */
export async function namesPersonInFields(db: DatabaseExecutor, references: readonly PersonFieldReference[], personId: string): Promise<boolean> {
  if (references.length === 0) {
    return false
  }

  // The type and key are parameters, never spliced into the SQL.
  const matches = references.map((reference) => sql`(${record.type} = ${reference.type} and ${record.fields} ->> ${reference.key} = ${personId})`)
  const rows = await db
    .select({ id: record.id })
    .from(record)
    .where(sql.join(matches, sql` or `))
    .limit(1)

  return rows.length > 0
}

/** A current record that names a Person as owner, with the workspace it is in. */
export interface OwnedRecordRow {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly status: string
  readonly reviewBy: string | null
  readonly workspaceId: string
  readonly workspaceSlug: string
  readonly workspaceName: string
}

/**
 * Current records that name `ownerId` as owner, in every workspace the scope
 * reaches. Ordered by workspace name, then title. At most `limit` rows.
 */
export async function listOwnedRecords(db: DatabaseExecutor, scope: WorkspaceScope, ownerId: string, limit: number): Promise<readonly OwnedRecordRow[]> {
  return db
    .select({
      id: record.id,
      type: record.type,
      title: record.title,
      status: record.status,
      reviewBy: record.reviewBy,
      workspaceId: workspace.id,
      workspaceSlug: workspace.slug,
      workspaceName: workspace.name,
    })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(withinScope(scope, record), eq(record.ownerId, ownerId), isNull(record.archivedAt)))
    .orderBy(asc(workspace.name), asc(record.title), asc(record.id))
    .limit(limit)
}

/** A current Person a caller may name as an owner in their workspace. */
export interface OwnerCandidateRow {
  readonly id: string
  readonly title: string
}

/**
 * The current (unarchived) Persons in this workspace that the scope reads,
 * by name. An owner must be one of them (ADR-0031). Empty when the scope
 * does not reach the workspace.
 */
export async function listOwnerCandidates(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string, limit: number): Promise<readonly OwnerCandidateRow[]> {
  return db
    .select({ id: record.id, title: record.title })
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.type, PERSON_RECORD_TYPE), isNull(record.archivedAt)))
    .orderBy(asc(record.title), asc(record.id))
    .limit(limit)
}

/**
 * Whether a platform account that signs in with this address is a member of
 * this workspace. The address is in lower case, as Better Auth stores it.
 * Only members count, so a workspace editor cannot write a Person with any
 * address and learn whether Lumen has an account for it (ADR-0031).
 */
export async function hasMemberAccountWithEmail(db: DatabaseExecutor, workspaceId: string, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .innerJoin(workspaceMember, eq(workspaceMember.userId, user.id))
    .where(and(eq(user.email, email), eq(workspaceMember.workspaceId, workspaceId)))
    .limit(1)

  return rows.length > 0
}

/** A current Person and their work email, for matching to Kelpie members (VEL-561). */
export interface PersonForMatching {
  readonly id: string
  readonly title: string
  readonly email: string | null
}

/**
 * The current Persons in this workspace that the scope reads: unarchived,
 * with the status `active`. A Person matches members of their own
 * workspace's Kelpie connection only (ADR-0031). The email is for matching
 * only. Ordered by name.
 */
export async function listActivePersonsForMatching(db: DatabaseExecutor, scope: WorkspaceScope, workspaceId: string): Promise<readonly PersonForMatching[]> {
  return db
    .select({ id: record.id, title: record.title, email: sql<string | null>`${record.fields} ->> 'email'` })
    .from(record)
    .where(and(withinScope(scope, record, workspaceId), eq(record.type, PERSON_RECORD_TYPE), eq(record.status, ACTIVE_PERSON_STATUS), isNull(record.archivedAt)))
    .orderBy(asc(record.title), asc(record.id))
}
