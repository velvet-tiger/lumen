import type { ReactNode } from 'react'

import type { Workspace } from '../session/session.ts'
import { AppShell } from '../shell/AppShell.tsx'
import type { Section } from '../shell/sections.ts'
import { HandbookChangesProvider } from './handbookChanges.tsx'
import { HandbookNav } from './HandbookNav.tsx'

/** The shell for every screen of the section that lists Pages: the usual frame, with the page tree in the sidebar. */
export function HandbookShell({ workspace, section, children }: { readonly workspace: Workspace; readonly section: Section; readonly children: ReactNode }) {
  return (
    <HandbookChangesProvider>
      <AppShell workspace={workspace} section={section} sidebar={(onNavigate) => <HandbookNav workspace={workspace} section={section} onNavigate={onNavigate} />}>
        {children}
      </AppShell>
    </HandbookChangesProvider>
  )
}
