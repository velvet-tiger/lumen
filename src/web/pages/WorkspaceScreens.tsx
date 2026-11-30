import { Navigate, useParams, useSearchParams } from 'react-router'

import { ADMIN_PAGE_PATH } from '../admin/adminPaths.ts'
import { HandbookPage } from '../handbook/HandbookPage.tsx'
import { HANDBOOK_LIST_VIEW } from '../handbook/handbookPaths.ts'
import { ReceivedInvitations } from '../invitations/ReceivedInvitations.tsx'

import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { AppShell } from '../shell/AppShell.tsx'
import { defaultSectionSlug, findSection, sectionPath, settingsSectionSlug } from '../shell/sections.ts'
import { RecordDetailPage } from '../records/RecordDetailPage.tsx'
import { RecordEditPage } from '../records/RecordEditPage.tsx'
import { RecordListPage } from '../records/RecordListPage.tsx'
import { RecordsElsewherePage } from '../records/RecordsElsewherePage.tsx'
import { HANDBOOK_SECTION_SLUG, homeWorkspaceForSection, recordTypeForSection } from '../records/recordSections.ts'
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
  const [search] = useSearchParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(sectionSlug)

  if (workspace === undefined || section === undefined) {
    return <NotFoundPage />
  }

  const recordType = recordTypeForSection(section.slug)
  const home = homeWorkspaceForSection(section.slug)
  // The handbook opens on its tree. `?view=list` shows the plain list of its pages.
  const showTree = section.slug === HANDBOOK_SECTION_SLUG && search.get('view') !== HANDBOOK_LIST_VIEW

  return (
    <AppShell workspace={workspace} section={section}>
      {home !== null && home !== workspace.slug ? (
        <RecordsElsewherePage workspace={workspace} section={section} homeSlug={home} />
      ) : section.slug === settingsSectionSlug ? (
        // Keyed by workspace, so switching workspaces starts the page afresh.
        <WorkspaceSettingsPage key={workspace.slug} workspace={workspace} />
      ) : showTree ? (
        <HandbookPage key={workspace.slug} workspace={workspace} section={section} />
      ) : recordType !== null ? (
        <RecordListPage key={`${workspace.slug}:${recordType}`} workspace={workspace} section={section} typeName={recordType} />
      ) : (
        <SectionPlaceholderPage workspace={workspace} section={section} />
      )}
    </AppShell>
  )
}

/**
 * `/w/:workspaceSlug/:sectionSlug/:recordId`, its `/edit`, and `/new`: one
 * record of the type the section lists, in the shell. A section that lists
 * no records has none of these screens.
 */
export function WorkspaceRecordScreen({ mode }: { readonly mode: 'view' | 'edit' | 'create' }) {
  const { workspaceSlug, sectionSlug, recordId } = useParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(sectionSlug)
  const recordType = section === undefined ? null : recordTypeForSection(section.slug)

  if (workspace === undefined || section === undefined || recordType === null || (mode !== 'create' && recordId === undefined)) {
    return <NotFoundPage />
  }

  const home = homeWorkspaceForSection(section.slug)

  if (home !== null && home !== workspace.slug) {
    return (
      <AppShell workspace={workspace} section={section}>
        <RecordsElsewherePage workspace={workspace} section={section} homeSlug={home} />
      </AppShell>
    )
  }

  // Keyed by workspace and record, so moving between them starts the screen afresh.
  const key = `${workspace.slug}:${recordType}:${recordId ?? 'new'}`

  return (
    <AppShell workspace={workspace} section={section}>
      {mode === 'view' && recordId !== undefined ? (
        <RecordDetailPage key={key} workspace={workspace} section={section} typeName={recordType} recordId={recordId} />
      ) : (
        <RecordEditPage key={key} workspace={workspace} section={section} typeName={recordType} recordId={mode === 'create' ? null : (recordId ?? null)} />
      )}
    </AppShell>
  )
}
