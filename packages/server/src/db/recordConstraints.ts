import { findPostgresError } from './workspaceConstraints.ts'

/**
 * What a constraint violation on the `record` table means to a caller. It
 * matches on the constraint name only, so no SQL or parameter reaches the
 * caller. Every other violation is a bug and is thrown.
 */

export type RecordConstraintRefusal = 'slug_taken' | 'invalid_owner' | 'owner_in_use' | 'email_taken' | 'page_has_children'

/** A write that inserts or updates a record, or a hard delete. The owner foreign key means different things in each. */
export type RecordConstraintContext = 'write' | 'delete'

const OWNER_FOREIGN_KEY = 'record_owner_id_record_id_fk'

/** A Page's parent (`db/schema/pageTree.ts`). */
const PAGE_PARENT_FOREIGN_KEY = 'page_tree_parent_fk'

/** One work email, one Person, within a workspace (`db/schema/records.ts`, ADR-0031). */
const PERSON_EMAIL_UNIQUE = 'record_person_workspace_email_unique'

const REFUSAL_BY_CONSTRAINT: Readonly<Record<string, RecordConstraintRefusal>> = {
  // Two writes with the same slug at once: the second waits for the first, then fails here.
  record_workspace_id_type_slug_unique: 'slug_taken',
  // The owner was deleted between the service's check and the write.
  [OWNER_FOREIGN_KEY]: 'invalid_owner',
  // Two Persons with one address at once: the second waits for the first, then fails here.
  [PERSON_EMAIL_UNIQUE]: 'email_taken',
}

/**
 * Postgres's codes for a unique violation, a foreign key violation (a write
 * naming a missing owner) and a restrict violation (deleting an owner).
 */
const CONSTRAINT_CODES = new Set(['23505', '23503', '23001'])

/** The refusal for a known record constraint violation, or null for anything else. */
export function classifyRecordConstraint(error: unknown, context: RecordConstraintContext): RecordConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code)) {
    return null
  }

  const constraint = database.constraint_name

  if (constraint === undefined) {
    return null
  }

  // On delete, the owner key refuses because another record still names
  // this one as its owner. The service checks first; this is the race.
  // The parent key refuses because a Page still sits under this one.
  if (context === 'delete') {
    if (constraint === PAGE_PARENT_FOREIGN_KEY) {
      return 'page_has_children'
    }

    return constraint === OWNER_FOREIGN_KEY ? 'owner_in_use' : null
  }

  return REFUSAL_BY_CONSTRAINT[constraint] ?? null
}
