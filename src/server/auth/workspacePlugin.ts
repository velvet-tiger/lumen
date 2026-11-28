import { isAPIError } from 'better-auth/api'
import { organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import postgres from 'postgres'

/**
 * Workspaces on Better Auth 1.7.28's organization plugin (ADR-0003).
 *
 * The plugin is the engine: it stores workspaces, memberships, roles and
 * workspace invitations, and checks who may change them. Lumen controls the
 * surface. Every one of the plugin's HTTP paths is disabled, so the only way
 * to reach it is through Lumen's own routes, which check the caller's scope
 * first and then call the plugin server-side.
 */

/**
 * What each role may do through the plugin. Only an owner manages members
 * and invitations. Editors and viewers differ in what they may do to records,
 * which is Lumen's own code (LIT-20), not the plugin's.
 */
const statements = {
  organization: ['update', 'delete'],
  member: ['create', 'update', 'delete'],
  invitation: ['create', 'cancel'],
} as const

const workspaceAccess = createAccessControl(statements)

const workspaceRolePermissions = {
  owner: workspaceAccess.newRole({
    organization: ['update', 'delete'],
    member: ['create', 'update', 'delete'],
    invitation: ['create', 'cancel'],
  }),
  editor: workspaceAccess.newRole({ organization: [], member: [], invitation: [] }),
  viewer: workspaceAccess.newRole({ organization: [], member: [], invitation: [] }),
}

/**
 * The plugin's model names in Lumen's database. Lumen already has an
 * `invitation` table for sign-in, so the plugin's must have another name.
 * Its `organizationId` field becomes `workspaceId` on every workspace-owned
 * table, which is the column the scope checks (db/workspaceScope.ts).
 */
const WORKSPACE_SCHEMA = {
  organization: { modelName: 'workspace' },
  member: { modelName: 'workspaceMember', fields: { organizationId: 'workspaceId' } },
  invitation: { modelName: 'workspaceInvitation', fields: { organizationId: 'workspaceId' } },
} as const

export interface WorkspacePluginDependencies {
  /** True when the account may create workspaces: platform admins only (plan §3). */
  readonly mayCreateWorkspace: (accountId: string) => Promise<boolean>
}

export function workspacePlugin(dependencies: WorkspacePluginDependencies) {
  return organization({
    ac: workspaceAccess,
    roles: workspaceRolePermissions,
    creatorRole: 'owner',
    allowUserToCreateOrganization: (account: { readonly id: string }) => dependencies.mayCreateWorkspace(account.id),
    teams: { enabled: false },
    dynamicAccessControl: { enabled: false },
    // No sendInvitationEmail: Lumen sends no email. The person invited learns
    // of it from whoever invited them, then accepts it in the app.
    schema: WORKSPACE_SCHEMA,
  })
}

/**
 * Every HTTP path the plugin registers, relative to the auth base path, read
 * from the plugin itself so a new endpoint in a later version is covered
 * without a change here. Better Auth answers each with 404 (`disabledPaths`,
 * matched exactly in `api/index.mjs` in 1.7.28). Server-side calls through
 * `auth.api` do not pass through that check, so they still work.
 */
export function workspacePluginPaths(plugin: ReturnType<typeof workspacePlugin>): readonly string[] {
  return Object.values(plugin.endpoints)
    .map((endpoint) => endpoint.path)
    .filter((path): path is string => typeof path === 'string')
}

/** Why the plugin, or the database under it, refused a workspace change. */
export type WorkspaceRefusal =
  | 'not_found'
  | 'forbidden'
  | 'invalid_role'
  | 'already_member'
  | 'already_invited'
  | 'last_owner'

/** The plugin's error codes Lumen expects, and what each means to a caller. */
const REFUSAL_BY_CODE: Readonly<Record<string, WorkspaceRefusal>> = {
  ORGANIZATION_NOT_FOUND: 'not_found',
  MEMBER_NOT_FOUND: 'not_found',
  INVITATION_NOT_FOUND: 'not_found',
  USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION: 'not_found',
  YOU_ARE_NOT_A_MEMBER_OF_THIS_ORGANIZATION: 'not_found',
  // An invitation for someone else must look like no invitation at all.
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION: 'not_found',
  YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION: 'forbidden',
  YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER: 'forbidden',
  YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER: 'forbidden',
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USERS_TO_THIS_ORGANIZATION: 'forbidden',
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE: 'forbidden',
  YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION: 'forbidden',
  ROLE_NOT_FOUND: 'invalid_role',
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: 'already_member',
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: 'already_invited',
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: 'last_owner',
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: 'last_owner',
}

/** Constraint violations in the workspace tables, and what each means to a caller. */
const REFUSAL_BY_CONSTRAINT: Readonly<Record<string, WorkspaceRefusal>> = {
  workspace_member_role_check: 'invalid_role',
  workspace_invitation_role_check: 'invalid_role',
  workspace_member_workspace_id_user_id_unique: 'already_member',
}

/** The Postgres error somewhere in an error's cause chain, if there is one. */
function findPostgresError(error: unknown): InstanceType<typeof postgres.PostgresError> | null {
  let current: unknown = error

  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof postgres.PostgresError) {
      return current
    }

    current = current.cause
  }

  return null
}

/**
 * The one place a workspace error from Better Auth becomes a Lumen refusal.
 * Returns null for anything unexpected, which the caller rethrows: a bug must
 * fail loudly, not turn into a refusal. A database error is matched on its
 * constraint name only, so no SQL or parameter reaches the caller.
 */
export function classifyWorkspaceError(error: unknown): WorkspaceRefusal | null {
  if (isAPIError(error)) {
    const code = error.body?.code

    return typeof code === 'string' ? (REFUSAL_BY_CODE[code] ?? null) : null
  }

  const database = findPostgresError(error)

  if (database === null || (database.code !== '23514' && database.code !== '23505')) {
    return null
  }

  const constraint = database.constraint_name

  return constraint === undefined ? null : (REFUSAL_BY_CONSTRAINT[constraint] ?? null)
}
