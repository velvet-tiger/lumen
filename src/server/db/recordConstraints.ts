import { findPostgresError } from './workspaceConstraints.ts'

/**
 * What a constraint violation on the `record` table means to a caller. It
 * matches on the constraint name only, so no SQL or parameter reaches the
 * caller. Every other violation is a bug and is thrown.
 */

export type RecordConstraintRefusal = 'slug_taken' | 'invalid_owner'

const REFUSAL_BY_CONSTRAINT: Readonly<Record<string, RecordConstraintRefusal>> = {
  // Two writes with the same slug at once: the second waits for the first, then fails here.
  record_workspace_id_type_slug_unique: 'slug_taken',
  // The owner was deleted between the service's check and the write.
  record_owner_id_record_id_fk: 'invalid_owner',
}

/** Postgres's codes for a unique violation and a foreign key violation. */
const CONSTRAINT_CODES = new Set(['23505', '23503'])

/** The refusal for a known record constraint violation, or null for anything else. */
export function classifyRecordConstraint(error: unknown): RecordConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code)) {
    return null
  }

  const constraint = database.constraint_name

  return constraint === undefined ? null : (REFUSAL_BY_CONSTRAINT[constraint] ?? null)
}
