import postgres from 'postgres'

/**
 * What a constraint violation in the workspace tables means to a caller.
 * Used for errors from the organization plugin and from Lumen's own writes.
 * It matches on the constraint name only, so no SQL or parameter reaches the
 * caller.
 */

export type WorkspaceConstraintRefusal = 'invalid_role' | 'already_member' | 'already_invited' | 'last_owner'

const REFUSAL_BY_CONSTRAINT: Readonly<Record<string, WorkspaceConstraintRefusal>> = {
  workspace_member_role_check: 'invalid_role',
  workspace_invitation_role_check: 'invalid_role',
  workspace_member_workspace_id_user_id_unique: 'already_member',
  workspace_invitation_pending_unique: 'already_invited',
  // The deferred trigger in migration 0003.
  workspace_member_owner_required: 'last_owner',
}

/** Postgres's codes for a CHECK violation and a unique violation. */
const CONSTRAINT_CODES = new Set(['23514', '23505'])

/** The Postgres error somewhere in an error's cause chain, if there is one. */
export function findPostgresError(error: unknown): InstanceType<typeof postgres.PostgresError> | null {
  let current: unknown = error

  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof postgres.PostgresError) {
      return current
    }

    current = current.cause
  }

  return null
}

/** The refusal for a known workspace constraint violation, or null for anything else. */
export function classifyWorkspaceConstraint(error: unknown): WorkspaceConstraintRefusal | null {
  const database = findPostgresError(error)

  if (database === null || !CONSTRAINT_CODES.has(database.code)) {
    return null
  }

  const constraint = database.constraint_name

  return constraint === undefined ? null : (REFUSAL_BY_CONSTRAINT[constraint] ?? null)
}
