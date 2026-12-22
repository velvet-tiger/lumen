import { findPostgresError } from './workspaceConstraints.ts'

/**
 * What a constraint violation on the `record_link` table means to a caller.
 * It matches on the constraint name only, so no SQL or parameter reaches the
 * caller. Every other violation is a bug and is thrown.
 */

export type LinkConstraintRefusal = 'link_exists' | 'self_link' | 'not_found'

const REFUSAL_BY_CONSTRAINT: Readonly<Record<string, LinkConstraintRefusal>> = {
  // Two creates of the same link at once: the second waits for the first, then fails here.
  record_link_source_id_target_id_kind_unique: 'link_exists',
  // The service refuses a self-link first; this is the database's own rule.
  record_link_not_self_check: 'self_link',
  // An end gone between the service's check and the insert. The service holds both ends locked, so this is a backstop.
  record_link_source_fk: 'not_found',
  record_link_target_id_record_id_fk: 'not_found',
}

/** Postgres's codes for a unique violation, a foreign key violation and a CHECK violation. */
const CONSTRAINT_CODES = new Set(['23505', '23503', '23514'])

/** The refusal for a known link constraint violation, or null for anything else. */
export function classifyLinkConstraint(error: unknown): LinkConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code)) {
    return null
  }

  const constraint = database.constraint_name

  return constraint === undefined ? null : (REFUSAL_BY_CONSTRAINT[constraint] ?? null)
}
