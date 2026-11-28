/**
 * The Drizzle schema barrel. drizzle-kit reads this to generate migrations, and
 * the database client is typed from it.
 *
 * TODO(LIT-19): no record tables yet. The record schema waits on decision D3
 * (one generic records table, or a table per type). Export each table from
 * here as it is added, then run `make db-generate`.
 */
export { AUDIT_ACTOR_KINDS, AUDIT_SURFACES, auditEntry } from './audit.ts'
export { account, invitation, session, user, verification } from './auth.ts'
export {
  platformAdmin,
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  workspace,
  workspaceInvitation,
  workspaceMember,
} from './workspaces.ts'
