import { MenuIcon } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'

import { Button } from '../components/ui/button.tsx'
import { Sheet, SheetContent, SheetTrigger } from '../components/ui/sheet.tsx'
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { PlaceholderSessionBadge } from './PlaceholderSessionBadge.tsx'
import { Rail } from './Rail.tsx'
import type { Section } from './sections.ts'

export type AppShellProps = {
  readonly workspace: Workspace
  readonly section: Section
  readonly children: ReactNode
}

/**
 * The frame every signed-in screen sits in. From the `md` breakpoint up the
 * rail is fixed on the left. Below it, a top bar opens the same rail in a
 * drawer, so the content gets the full width of a phone.
 */
export function AppShell({ workspace, section, children }: AppShellProps) {
  const { session, isPlaceholder, signOut } = useSignedInSession()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const railProps = { session, workspace, section, isPlaceholder, onSignOut: signOut }

  return (
    <div className="min-h-full">
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col bg-sidebar text-sidebar-ink md:flex">
        <p className="px-5 pt-5 pb-2 text-lg font-semibold tracking-tight">Lumen</p>
        <Rail {...railProps} />
      </aside>

      <div className="flex min-h-full flex-col md:pl-64">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-surface px-2 md:hidden">
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open navigation">
                <MenuIcon className="size-5" aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              title="Lumen"
              closeLabel="Close navigation"
              className="bg-sidebar text-sidebar-ink"
              titleClassName="px-5 pt-5 pb-2 text-lg tracking-tight"
            >
              <Rail {...railProps} onNavigate={() => setDrawerOpen(false)} />
            </SheetContent>
          </Sheet>
          <span className="min-w-0 flex-1 truncate font-semibold text-ink">{workspace.name}</span>
          {isPlaceholder ? <PlaceholderSessionBadge /> : null}
        </header>

        <main className="flex-1 p-4 sm:p-6 md:p-10">{children}</main>
      </div>
    </div>
  )
}
