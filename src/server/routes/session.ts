import { Hono } from 'hono'

import type { AuditService } from '../services/audit.ts'
import type { PlatformAdminService } from '../services/platformAdmin.ts'
import { describeSession } from '../services/session.ts'
import type { WorkspaceService } from '../services/workspaces.ts'
import { accountOf, requireSession } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'

export const SESSION_PATH = '/v1/session'

/**
 * GET /v1/session: the signed-in account, its workspaces and its role in
 * each, and whether it may see the audit log and the admin screens. Or 401 when the
 * request carries no live session, or one whose access was withdrawn (see
 * requireSession). The UI calls it on load to decide between the app and the
 * sign-in page.
 */
export function sessionRoutes(
  dependencies: SessionCheckDependencies & {
    readonly workspaces: Pick<WorkspaceService, 'listForAccount'>
    readonly audit: Pick<AuditService, 'canViewAuditLog'>
    readonly admin: Pick<PlatformAdminService, 'isPlatformAdmin'>
  },
): Hono<{ Variables: SessionVariables }> {
  const routes = new Hono<{ Variables: SessionVariables }>()

  routes.get(SESSION_PATH, requireSession(dependencies), async (c) => {
    const account = accountOf(c)
    const workspaces = await dependencies.workspaces.listForAccount(account.id)
    const canViewAuditLog = await dependencies.audit.canViewAuditLog(account.id)
    const platformAdmin = await dependencies.admin.isPlatformAdmin(account.id)

    c.header('Cache-Control', 'no-store')
    return c.json(describeSession(account, workspaces, { canViewAuditLog, platformAdmin }), 200)
  })

  return routes
}
