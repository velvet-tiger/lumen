import type { ReactNode } from 'react'
import { Navigate, Outlet, useParams, useSearchParams } from 'react-router'

import { ActivityPage } from '../activity/ActivityPage.tsx'
import { ADMIN_PAGE_PATH } from '../admin/adminPaths.ts'
import { CoveragePage } from '../compliance/CoveragePage.tsx'
import { FRAMEWORK_TYPE_NAME } from '../compliance/coveragePaths.ts'
import { HandbookLanding } from '../handbook/HandbookLanding.tsx'
import { HandbookPage } from '../handbook/HandbookPage.tsx'
import { HANDBOOK_ARRANGE_VIEW, HANDBOOK_LIST_VIEW } from '../handbook/handbookPaths.ts'
import { HandbookShell } from '../handbook/HandbookShell.tsx'
import { InstanceScreen } from '../instance/InstanceScreen.tsx'
import { ReceivedInvitations } from '../invitations/ReceivedInvitations.tsx'

import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { AppShell } from '../shell/AppShell.tsx'
import { findSection, sectionPath, useRail } from '../shell/sections.ts'
import type { Section } from '../shell/sections.ts'
import { RecordDetailPage } from '../records/RecordDetailPage.tsx'
import { RecordEditPage } from '../records/RecordEditPage.tsx'
import { RecordListPage } from '../records/RecordListPage.tsx'
import { PAGE_TYPE_NAME } from '../records/recordSections.ts'
import { SearchPage } from '../search/SearchPage.tsx'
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

/** The record type a section lists, or null for a section that is not a list of records. */
function recordTypeOf(section: Section): string | null {
  return section.shows.kind === 'records' ? section.shows.recordType : null
}

/** The frame for a section's screens: the handbook's, with its page tree in the sidebar, or the usual one. */
function SectionShell({ workspace, section, children }: { readonly workspace: Workspace; readonly section: Section; readonly children: ReactNode }) {
  return recordTypeOf(section) === PAGE_TYPE_NAME ? (
    <HandbookShell workspace={workspace} section={section}>
      {children}
    </HandbookShell>
  ) : (
    <AppShell workspace={workspace} section={section}>
      {children}
    </AppShell>
  )
}

/** `/`: opens the first workspace the person can see. */
export function FirstWorkspaceRedirect() {
  const { session, signOut } = useSignedInSession()
  const rail = useRail()
  const first = session.workspaces[0]

  if (first === undefined) {
    return (
      <NoWorkspacesPage onSignOut={signOut} adminPath={session.platformAdmin ? ADMIN_PAGE_PATH : null}>
        <ReceivedInvitations />
      </NoWorkspacesPage>
    )
  }

  return <Navigate replace to={sectionPath(first.slug, rail.landing.slug)} />
}

/** `/w/:workspaceSlug`: opens the workspace's landing section. */
export function WorkspaceRedirect() {
  const { workspaceSlug } = useParams()
  const rail = useRail()
  const workspace = useVisibleWorkspace(workspaceSlug)

  if (workspace === undefined) {
    return <NotFoundPage />
  }

  return <Navigate replace to={sectionPath(workspace.slug, rail.landing.slug)} />
}

/**
 * `/w/:workspaceSlug/:sectionSlug` and everything under it. A section that
 * shows a screen of the instance's own (ADR-0034) gives the screen all of
 * those addresses. One element for all of them, so the screen keeps its state
 * as its address changes. Any other section goes on to its own routes.
 */
export function WorkspaceSectionRoot() {
  const { workspaceSlug, sectionSlug } = useParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(useRail(), sectionSlug)

  if (workspace === undefined || section === undefined || section.shows.kind !== 'screen') {
    return <Outlet />
  }

  const { screen } = section.shows

  return (
    <AppShell workspace={workspace} section={section}>
      {/* Keyed by workspace and screen, so nothing carries over between them. */}
      <InstanceScreen key={`${workspace.slug}:${screen}`} workspace={workspace} section={section} screen={screen} />
    </AppShell>
  )
}

/** `/w/:workspaceSlug/:sectionSlug`: one section of one workspace, in the shell. */
export function WorkspaceSectionScreen() {
  const { workspaceSlug, sectionSlug } = useParams()
  const [search] = useSearchParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(useRail(), sectionSlug)

  if (workspace === undefined || section === undefined) {
    return <NotFoundPage />
  }

  const recordType = recordTypeOf(section)
  // The section that lists Pages opens on its first page, with the tree in the sidebar.
  // `?view=arrange` shows the full tree with its controls, and `?view=list` the plain list of its pages.
  const view = search.get('view')
  const handbook = recordType === PAGE_TYPE_NAME && view !== HANDBOOK_LIST_VIEW ? (view === HANDBOOK_ARRANGE_VIEW ? 'arrange' : 'landing') : null
  return (
    <SectionShell workspace={workspace} section={section}>
      {section.shows.kind === 'search' ? (
        <SearchPage workspace={workspace} section={section} />
      ) : section.shows.kind === 'settings' ? (
        // Keyed by workspace, so switching workspaces starts the page afresh.
        <WorkspaceSettingsPage key={workspace.slug} workspace={workspace} />
      ) : section.shows.kind === 'activity' ? (
        // Keyed by workspace, so a feed never shows another workspace's changes.
        <ActivityPage key={workspace.slug} workspace={workspace} />
      ) : handbook === 'arrange' ? (
        <HandbookPage key={workspace.slug} workspace={workspace} section={section} />
      ) : handbook === 'landing' ? (
        <HandbookLanding key={workspace.slug} workspace={workspace} section={section} />
      ) : recordType !== null ? (
        <RecordListPage key={`${workspace.slug}:${recordType}`} workspace={workspace} section={section} typeName={recordType} />
      ) : (
        <SectionPlaceholderPage workspace={workspace} section={section} />
      )}
    </SectionShell>
  )
}

/**
 * `/w/:workspaceSlug/:sectionSlug/:recordId`, its `/edit`, and `/new`: one
 * record of the type the section lists, in the shell. A section that lists
 * no records has none of these screens. `/coverage` is a Framework's
 * coverage view, so only a section that lists Frameworks has it.
 */
export function WorkspaceRecordScreen({ mode }: { readonly mode: 'view' | 'edit' | 'create' | 'coverage' }) {
  const { workspaceSlug, sectionSlug, recordId } = useParams()
  const workspace = useVisibleWorkspace(workspaceSlug)
  const section = findSection(useRail(), sectionSlug)
  const recordType = section === undefined ? null : recordTypeOf(section)

  if (
    workspace === undefined ||
    section === undefined ||
    recordType === null ||
    (mode !== 'create' && recordId === undefined) ||
    (mode === 'coverage' && recordType !== FRAMEWORK_TYPE_NAME)
  ) {
    return <NotFoundPage />
  }

  // Keyed by workspace and record, so moving between them starts the screen afresh.
  const key = `${workspace.slug}:${recordType}:${recordId ?? 'new'}`

  return (
    <SectionShell workspace={workspace} section={section}>
      {mode === 'coverage' && recordId !== undefined ? (
        <CoveragePage key={key} workspace={workspace} section={section} frameworkId={recordId} />
      ) : mode === 'view' && recordId !== undefined ? (
        <RecordDetailPage key={key} workspace={workspace} section={section} typeName={recordType} recordId={recordId} />
      ) : (
        <RecordEditPage key={key} workspace={workspace} section={section} typeName={recordType} recordId={mode === 'create' ? null : (recordId ?? null)} />
      )}
    </SectionShell>
  )
}
