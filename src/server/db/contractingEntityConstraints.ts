import { findPostgresError } from './workspaceConstraints.ts'

/**
 * What a constraint violation on the `contracting_entity` table means to a
 * caller (ADR-0025). It matches on the constraint name only, so no SQL or
 * parameter reaches the caller. Every other violation is a bug and is thrown.
 */

export type ContractingEntityConstraintRefusal = 'contracting_entity_key_taken' | 'contracting_entity_name_taken'

/** Postgres's code for a unique violation. */
const UNIQUE_VIOLATION = '23505'

/** The refusal for a known constraint violation, or null for anything else. */
export function classifyContractingEntityConstraint(error: unknown): ContractingEntityConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || database.code !== UNIQUE_VIOLATION) {
    return null
  }

  // Two writes of one key or name at once: the second waits for the first, then fails here.
  switch (database.constraint_name) {
    case 'contracting_entity_key_unique':
      return 'contracting_entity_key_taken'
    case 'contracting_entity_name_unique':
      return 'contracting_entity_name_taken'
    default:
      return null
  }
}
