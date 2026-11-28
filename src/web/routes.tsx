import type { RouteObject } from 'react-router'

import { AuditLogPage } from './audit/AuditLogPage.tsx'
import { AUDIT_LOG_PATH } from './audit/auditLog.ts'
import { NotFoundPage } from './pages/NotFoundPage.tsx'
import { StatusPage } from './pages/StatusPage.tsx'
import { FirstWorkspaceRedirect, WorkspaceRedirect, WorkspaceSectionScreen } from './pages/WorkspaceScreens.tsx'
import { SessionRoot } from './session/SessionRoot.tsx'

/**
 * Every route in the UI. Shared by the browser entry point and the tests, so
 * the tests exercise the real routing.
 */
export function createRoutes(): RouteObject[] {
  return [
    { path: '/status', element: <StatusPage /> },
    {
      path: '/',
      element: <SessionRoot />,
      children: [
        { index: true, element: <FirstWorkspaceRedirect /> },
        { path: AUDIT_LOG_PATH.slice(1), element: <AuditLogPage /> },
        { path: 'w/:workspaceSlug', element: <WorkspaceRedirect /> },
        { path: 'w/:workspaceSlug/:sectionSlug', element: <WorkspaceSectionScreen /> },
      ],
    },
    { path: '*', element: <NotFoundPage /> },
  ]
}
