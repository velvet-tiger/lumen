import { Navigate } from 'react-router'
import type { RouteObject } from 'react-router'

import { AdminPage } from './admin/AdminPage.tsx'
import { ADMIN_PAGE_PATH } from './admin/adminPaths.ts'
import { AdminWorkspacePage } from './admin/AdminWorkspacePage.tsx'
import { AuditLogPage } from './audit/AuditLogPage.tsx'
import { COVERAGE_SEGMENT } from './compliance/coveragePaths.ts'
import { ConnectedAppsPage } from './connect/ConnectedAppsPage.tsx'
import { ConnectPage } from './connect/ConnectPage.tsx'
import { CONNECT_PAGE_PATH, CONNECTED_APPS_PAGE_PATH } from './connect/connectPaths.ts'
import { AUDIT_LOG_PATH } from './audit/auditLog.ts'
import { ApiKeysPage } from './keys/ApiKeysPage.tsx'
import { API_KEYS_PAGE_PATH } from './keys/apiKeysPaths.ts'
import { InvitationsPage } from './invitations/InvitationsPage.tsx'
import { INVITATIONS_PAGE_PATH } from './invitations/invitationsPaths.ts'
import { NotFoundPage } from './pages/NotFoundPage.tsx'
import { StatusPage } from './pages/StatusPage.tsx'
import { FirstWorkspaceRedirect, WorkspaceRecordScreen, WorkspaceRedirect, WorkspaceSectionRoot, WorkspaceSectionScreen } from './pages/WorkspaceScreens.tsx'
import { NEW_RECORD_SEGMENT } from './records/recordSections.ts'
import { SessionRoot } from './session/SessionRoot.tsx'
import { SectionsRoot } from './shell/SectionsRoot.tsx'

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
        // Where an MCP client sends a person to approve it (VEL-550). A signed-out person signs in here first.
        // It has no rail, so it does not wait for the sections.
        { path: CONNECT_PAGE_PATH.slice(1), element: <ConnectPage /> },
        // The API keys page moved under /account. The old address still works, for bookmarks.
        { path: 'api-keys', element: <Navigate replace to={API_KEYS_PAGE_PATH} /> },
        {
          // Every screen with the rail, or that opens a section, waits for the sections (VEL-586).
          element: <SectionsRoot />,
          children: [
            { index: true, element: <FirstWorkspaceRedirect /> },
            { path: AUDIT_LOG_PATH.slice(1), element: <AuditLogPage /> },
            { path: ADMIN_PAGE_PATH.slice(1), element: <AdminPage /> },
            { path: `${ADMIN_PAGE_PATH.slice(1)}/workspaces/:workspaceSlug`, element: <AdminWorkspacePage /> },
            { path: INVITATIONS_PAGE_PATH.slice(1), element: <InvitationsPage /> },
            { path: API_KEYS_PAGE_PATH.slice(1), element: <ApiKeysPage /> },
            { path: CONNECTED_APPS_PAGE_PATH.slice(1), element: <ConnectedAppsPage /> },
            { path: 'w/:workspaceSlug', element: <WorkspaceRedirect /> },
            {
              // A section that shows a screen of the instance's own takes every address under it. Any other section has these.
              path: 'w/:workspaceSlug/:sectionSlug',
              element: <WorkspaceSectionRoot />,
              children: [
                { index: true, element: <WorkspaceSectionScreen /> },
                { path: NEW_RECORD_SEGMENT, element: <WorkspaceRecordScreen mode="create" /> },
                { path: ':recordId', element: <WorkspaceRecordScreen mode="view" /> },
                { path: ':recordId/edit', element: <WorkspaceRecordScreen mode="edit" /> },
                { path: `:recordId/${COVERAGE_SEGMENT}`, element: <WorkspaceRecordScreen mode="coverage" /> },
                { path: '*', element: <NotFoundPage /> },
              ],
            },
          ],
        },
      ],
    },
    { path: '*', element: <NotFoundPage /> },
  ]
}
