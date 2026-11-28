import { Navigate, useParams } from 'react-router'

import { ADMIN_PAGE_PATH } from '../admin/adminPaths.ts'
import { ReceivedInvitations } from '../invitations/ReceivedInvitations.tsx'

import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { AppShell } from '../shell/AppShell.tsx'
import { defaultSectionSlug, findSection, sectionPath, settingsSectionSlug } from '../shell/sections.ts'
import { WorkspaceSettingsPage } from '../workspace/WorkspaceSettingsPage.tsx'
import { NotFoundPage } from './NotFoundPage.tsx'
import { SectionPlaceholderPage } from './SectionPlaceholderPage.tsx'
import { NoWorkspacesPage } from './SessionStatePages.tsx'

/**
 * The workspace with this slug, if the session has it. A slug that does not
 * exist and one the person cannot see both give undefined, so callers cannot
 * tell them apart.
 */
function useVisibleWorkspace(slug: string | undefined): Workspace | undefined {
  const { session } = useSignedInSession()

  return session.workspaces.find((workspace) => workspace.slug === slug)
}

/** `/`: opens the first workspace the person can see. */
export function FirstWorkspaceRedirect() {
  const { session, signOut } = useSignedInSession()
  const first = session.workspaces[0]

  if (first === undefined) {
    return (
      <NoWorkspacesPage onSignOut={signOut} adminPath={session.platformAdmin ? ADMIN_PAGE_PATH : null}>
        <ReceivedInvitations />
      </NoWorkspacesPage>
    )
  }

  return <Navigate replace to={sectionPath(first.slug, defaultSectionSlug)} />
}

/** `/w/:workspaceSlug`: opens the workspace's default section. */
export function WorkspaceRedirect() {
  const { workspaceSlug } = useParams()
  const workspace = useVisibleWorkspace(workspaceSlug)

  if (workspace === undefined) {
    return <NotFoundPage />
  }

  return <Navigate replace to={sectionPath(workspace.slug, defaultSectionSlug)} />
}

/** `/w/:workspaceSlug/:sectionSlug`: one section of one workspace, in the shell. */
export function WorkspaceSectionScreen() {
  const { workspaceSlug, sectionSlug } = useParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(sectionSlug)

  if (workspace === undefined || section === undefined) {
    return <NotFoundPage />
  }

  return (
    <AppShell workspace={workspace} section={section}>
      {section.slug === settingsSectionSlug ? (
        // Keyed by workspace, so switching workspaces starts the page afresh.
        <WorkspaceSettingsPage key={workspace.slug} workspace={workspace} />
      ) : (
        <SectionPlaceholderPage workspace={workspace} section={section} />
      )}
    </AppShell>
  )
}
