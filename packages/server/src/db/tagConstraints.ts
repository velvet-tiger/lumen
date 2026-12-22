import { findPostgresError } from './workspaceConstraints.ts'

/**
 * What a constraint violation on the `tag` and `record_tag` tables means to
 * a caller. It matches on the constraint name only, so no SQL or parameter
 * reaches the caller. Every other violation is a bug and is thrown.
 */

export type TagConstraintRefusal = 'tag_name_taken' | 'tag_in_use' | 'tag_invalid'

/** A tag write, or a record write that sets tags. The tag key means different things in each. */
export type TagConstraintContext = 'tag' | 'record'

const TAG_FOREIGN_KEY = 'record_tag_tag_fk'

/** Postgres's codes for a unique violation, a foreign key violation and a restrict violation. */
const CONSTRAINT_CODES = new Set(['23505', '23503', '23001'])

/** The refusal for a known tag constraint violation, or null for anything else. */
export function classifyTagConstraint(error: unknown, context: TagConstraintContext): TagConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code)) {
    return null
  }

  const constraint = database.constraint_name

  // Two writes of one name at once: the second waits for the first, then fails here.
  if (constraint === 'tag_workspace_id_name_unique') {
    return context === 'tag' ? 'tag_name_taken' : null
  }

  if (constraint !== TAG_FOREIGN_KEY) {
    return null
  }

  // A delete: a record gained the tag after the service's check. A record write: the tag went
  // between the service's check and the insert. Both hold the tag locked, so each is a backstop.
  return context === 'tag' ? 'tag_in_use' : 'tag_invalid'
}
