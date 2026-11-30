import type { RouteObject } from 'react-router'

import { AdminPage } from './admin/AdminPage.tsx'
import { ADMIN_PAGE_PATH } from './admin/adminPaths.ts'
import { AdminWorkspacePage } from './admin/AdminWorkspacePage.tsx'
import { AuditLogPage } from './audit/AuditLogPage.tsx'
import { AUDIT_LOG_PATH } from './audit/auditLog.ts'
import { API_KEYS_PAGE_PATH, ApiKeysPage } from './keys/ApiKeysPage.tsx'
import { INVITATIONS_PAGE_PATH, InvitationsPage } from './invitations/InvitationsPage.tsx'
import { NotFoundPage } from './pages/NotFoundPage.tsx'
import { StatusPage } from './pages/StatusPage.tsx'
import { FirstWorkspaceRedirect, WorkspaceRecordScreen, WorkspaceRedirect, WorkspaceSectionScreen } from './pages/WorkspaceScreens.tsx'
import { NEW_RECORD_SEGMENT } from './records/recordSections.ts'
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
        { path: ADMIN_PAGE_PATH.slice(1), element: <AdminPage /> },
        { path: `${ADMIN_PAGE_PATH.slice(1)}/workspaces/:workspaceSlug`, element: <AdminWorkspacePage /> },
        { path: INVITATIONS_PAGE_PATH.slice(1), element: <InvitationsPage /> },
        { path: API_KEYS_PAGE_PATH.slice(1), element: <ApiKeysPage /> },
        { path: 'w/:workspaceSlug', element: <WorkspaceRedirect /> },
        { path: 'w/:workspaceSlug/:sectionSlug', element: <WorkspaceSectionScreen /> },
        { path: `w/:workspaceSlug/:sectionSlug/${NEW_RECORD_SEGMENT}`, element: <WorkspaceRecordScreen mode="create" /> },
        { path: 'w/:workspaceSlug/:sectionSlug/:recordId', element: <WorkspaceRecordScreen mode="view" /> },
        { path: 'w/:workspaceSlug/:sectionSlug/:recordId/edit', element: <WorkspaceRecordScreen mode="edit" /> },
      ],
    },
    { path: '*', element: <NotFoundPage /> },
  ]
}
