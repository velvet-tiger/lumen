import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, user, workspace } from './schema/index.ts'
import { withinDirectoryNames, withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'
import { serverInstance } from '../../instance/server/settings.ts'
import { ACTIVE_PERSON_STATUS } from '../records/personType.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'

/**
 * Reads for the Person rules (plan §3, §5.3). Each one says in its name what
 * it reads beyond the caller's own scope. Changes nothing.
 */

/** A Person in the directory: what the rules need to check a manager. `manager` is a Person's id, or null. */
export interface DirectoryPersonLink {
  readonly id: string
  readonly archived: boolean
  readonly manager: string | null
}

/** Every Person in the directory workspace, archived ones too. Reads the directory itself, not a caller's scope. */
export async function listDirectoryPersonLinks(db: DatabaseExecutor): Promise<readonly DirectoryPersonLink[]> {
  const rows = await db
    .select({ id: record.id, archivedAt: record.archivedAt, manager: sql<string | null>`${record.fields} ->> 'manager'` })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(eq(workspace.slug, serverInstance.personDirectory.slug), eq(record.type, PERSON_RECORD_TYPE)))

  return rows.map((row) => ({ id: row.id, archived: row.archivedAt !== null, manager: row.manager }))
}

/**
 * The id of the Person, other than `exceptId`, whose work email is this one,
 * or null. Compared in lower case, as the unique index on Person emails does.
 */
export async function findPersonIdByEmail(db: DatabaseExecutor, email: string, exceptId: string | null): Promise<string | null> {
  const [row] = await db
    .select({ id: record.id })
    .from(record)
    .where(
      and(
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

/** A Person in the directory that any workspace member may name as an owner. Names only, from the directory workspace. */
export interface DirectoryPersonName {
  readonly id: string
  readonly title: string
  readonly workspaceId: string
  readonly workspaceSlug: string
  readonly workspaceName: string
}

/**
 * The current (unarchived) Persons in the directory workspace, by name, for a
 * caller in any workspace. Empty for a caller who reaches no workspace.
 */
export async function listDirectoryPersonNames(db: DatabaseExecutor, scope: WorkspaceScope, limit: number): Promise<readonly DirectoryPersonName[]> {
  return db
    .select({
      id: record.id,
      title: record.title,
      workspaceId: workspace.id,
      workspaceSlug: workspace.slug,
      workspaceName: workspace.name,
    })
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(withinDirectoryNames(scope, serverInstance.personDirectory.slug), eq(record.type, PERSON_RECORD_TYPE), isNull(record.archivedAt)))
    .orderBy(asc(record.title), asc(record.id))
    .limit(limit)
}

/** A current Person's id and name, read under the directory-names exception. */
export interface DirectoryPersonNameById {
  readonly id: string
  readonly title: string
}

/**
 * The names of those of `ids` that are current Persons in the directory
 * workspace, for a caller in any workspace (decision 22). Empty for a caller
 * who reaches no workspace. Used for link ends the caller cannot otherwise
 * see: a name only, never the rest of the record.
 */
export async function listDirectoryPersonNamesById(db: DatabaseExecutor, scope: WorkspaceScope, ids: readonly string[]): Promise<readonly DirectoryPersonNameById[]> {
  if (ids.length === 0) {
    return []
  }

  return db
    .select({ id: record.id, title: record.title })
    .from(record)
    .where(and(withinDirectoryNames(scope, serverInstance.personDirectory.slug), eq(record.type, PERSON_RECORD_TYPE), isNull(record.archivedAt), inArray(record.id, [...ids])))
}

/** Whether a platform account signs in with this address. The address is in lower case, as Better Auth stores it. */
export async function hasAccountWithEmail(db: DatabaseExecutor, email: string): Promise<boolean> {
  const rows = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1)

  return rows.length > 0
}

/** A current Person and their work email, for matching to Kelpie members (VEL-561). */
export interface DirectoryPersonForMatching {
  readonly id: string
  readonly title: string
  readonly email: string | null
}

/**
 * The current Persons in the directory workspace: unarchived, with the status
 * `active`. Read under the directory-names exception, for a caller in any
 * workspace, so a workspace owner outside the directory can check who has no
 * Kelpie user. The email is for matching only. A caller shows the id and name,
 * never the email, as the owner-candidate list does. Ordered by name.
 */
export async function listActiveDirectoryPersonsForMatching(db: DatabaseExecutor, scope: WorkspaceScope): Promise<readonly DirectoryPersonForMatching[]> {
  return db
    .select({ id: record.id, title: record.title, email: sql<string | null>`${record.fields} ->> 'email'` })
    .from(record)
    .where(
      and(
        withinDirectoryNames(scope, serverInstance.personDirectory.slug),
        eq(record.type, PERSON_RECORD_TYPE),
        eq(record.status, ACTIVE_PERSON_STATUS),
        isNull(record.archivedAt),
      ),
    )
    .orderBy(asc(record.title), asc(record.id))
}
