/**
 * The Drizzle schema barrel. drizzle-kit reads this to generate migrations, and
 * the database client is typed from it.
 *
 * Export each table from here as it is added, then run `make db-generate`.
 */
export { AUDIT_ACTOR_KINDS, AUDIT_SURFACES, auditEntry } from './audit.ts'
export { account, invitation, session, user, verification } from './auth.ts'
export { RECORD_CLASSIFICATIONS, RECORD_SLUG_PATTERN, record } from './records.ts'
export {
  platformAdmin,
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  workspace,
  workspaceInvitation,
  workspaceMember,
} from './workspaces.ts'
