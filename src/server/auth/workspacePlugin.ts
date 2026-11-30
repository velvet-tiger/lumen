import { isAPIError } from 'better-auth/api'
import { organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'

import { classifyWorkspaceConstraint } from '../db/workspaceConstraints.ts'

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
 * What each role may do through the plugin. Only an owner manages members,
 * invitations and API keys (LIT-36). Editors and viewers differ in what they
 * may do to records, which is Lumen's own code (LIT-20), not the plugin's.
 */
const statements = {
  organization: ['update', 'delete'],
  member: ['create', 'update', 'delete'],
  invitation: ['create', 'cancel'],
  apiKey: ['create', 'read', 'update', 'delete'],
} as const

const workspaceAccess = createAccessControl(statements)

const workspaceRolePermissions = {
  owner: workspaceAccess.newRole({
    organization: ['update', 'delete'],
    member: ['create', 'update', 'delete'],
    invitation: ['create', 'cancel'],
    apiKey: ['create', 'read', 'update', 'delete'],
  }),
  editor: workspaceAccess.newRole({ organization: [], member: [], invitation: [], apiKey: [] }),
  viewer: workspaceAccess.newRole({ organization: [], member: [], invitation: [], apiKey: [] }),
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

/**
 * How long a workspace invitation lasts: seven days, long enough to cover a
 * weekend and a week of leave. The plugin reads `invitationExpiresIn` in
 * seconds (`getDate(..., "sec")`, `adapter.mjs:738` and
 * `routes/crud-invites.mjs:141` in 1.7.28). Its default is 48 hours.
 */
export const WORKSPACE_INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60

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
    invitationExpiresIn: WORKSPACE_INVITATION_LIFETIME_SECONDS,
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
  | 'limit_reached'
  | 'email_unverified'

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
  // The plugin's defaults are 100 members and 100 pending invitations per
  // workspace. Lumen keeps them (ADR-0003): about 5 people use it (plan §3).
  INVITATION_LIMIT_REACHED: 'limit_reached',
  ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: 'limit_reached',
  // Google vouches for every address Lumen signs in, so this should never
  // happen. If it does, say so rather than fail the request.
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION: 'email_unverified',
  // addMember, for an account id that does not exist.
  USER_NOT_FOUND: 'not_found',
}

/**
 * The one place a workspace error from Better Auth becomes a Lumen refusal.
 * Returns null for anything unexpected, which the caller rethrows: a bug must
 * fail loudly, not turn into a refusal.
 *
 * Most plugin errors carry a code. A few in 1.7.28 carry only a message,
 * such as `new APIError("BAD_REQUEST", { message: "ROLE_NOT_FOUND: x" })`
 * in createInvitation, so the message prefix is checked too.
 */
export function classifyWorkspaceError(error: unknown): WorkspaceRefusal | null {
  if (isAPIError(error)) {
    const code = error.body?.code

    if (typeof code === 'string') {
      return REFUSAL_BY_CODE[code] ?? null
    }

    const message = error.body?.message
    const prefix = typeof message === 'string' ? message.split(':')[0] : undefined

    return prefix === undefined ? null : (REFUSAL_BY_CODE[prefix] ?? null)
  }

  return classifyWorkspaceConstraint(error)
}
