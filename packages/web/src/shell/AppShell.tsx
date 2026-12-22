import { MenuIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useBrand } from '../brand/brandContext.ts'
import { Button } from '../components/ui/button.tsx'
import { Sheet, SheetContent, SheetTrigger } from '../components/ui/sheet.tsx'
import { SearchBox } from '../search/SearchBox.tsx'
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { AccountMenu } from './AccountMenu.tsx'
import { MainMenu } from './MainMenu.tsx'
import { ProductMark } from './ProductMark.tsx'
import { DrawerRail, SidebarRail } from './Rail.tsx'
import type { Section } from './sections.ts'
import { useRail } from './sections.ts'

export type AppShellProps = {
  readonly workspace: Workspace
  /** Absent on account pages, which have no section to mark in the rail. */
  readonly section?: Section
  /**
   * What a section adds to the sidebar under its own menu, such as the
   * handbook's page tree. Given the drawer's close function in the drawer,
   * and undefined in the fixed sidebar.
   */
  readonly sidebar?: (onNavigate: (() => void) | undefined) => ReactNode
  readonly children: ReactNode
}

/**
 * 1100px. Above it the top bar holds the top menu, the sidebar is fixed below
 * it, and the drawer is not needed. Below it the top menu and the sidebar fold
 * into the drawer. Keep it in step with the `min-[68.75rem]:` classes below.
 */
const fixedRailQuery = '(min-width: 68.75rem)'

const mainContentId = 'main-content'

/**
 * Closes the drawer when the window widens past 1100px, where the top menu and
 * the fixed sidebar take over. Otherwise the drawer would stay open over them.
 */
function useCloseWhenRailFixed(close: () => void): void {
  useEffect(() => {
    // jsdom, which the web tests run in, has no matchMedia. Every browser Lumen
    // supports has it. Without it there is no breakpoint to watch, so there is
    // nothing to listen for.
    if (typeof window.matchMedia !== 'function') {
      return
    }

    const query = window.matchMedia(fixedRailQuery)
    const onChange = (event: MediaQueryListEvent): void => {
      if (event.matches) {
        close()
      }
    }

    query.addEventListener('change', onChange)

    return () => query.removeEventListener('change', onChange)
  }, [close])
}

/**
 * The frame every signed-in screen sits in. A top bar runs across the top with
 * the search box and the account menu. From 1100px up it also holds the brand
 * and the top menu, and a sidebar below it holds the workspace switcher, the
 * current group's sections and settings. Below 1100px a button in the top bar
 * opens all of that in a drawer, so the content gets the full width of a phone.
 */
export function AppShell({ workspace, section, sidebar, children }: AppShellProps) {
  const brand = useBrand()
  const { session, signOut } = useSignedInSession()
  const { search } = useRail()
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Set when the drawer closes because the person navigated. Radix would
  // otherwise return focus to the menu button, over the new page's heading.
  const navigatedFromDrawer = useRef(false)

  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const navigateFromDrawer = useCallback(() => {
    navigatedFromDrawer.current = true
    setDrawerOpen(false)
  }, [])

  useCloseWhenRailFixed(closeDrawer)

  const railProps = { workspaces: session.workspaces, workspace, ...(section === undefined ? {} : { section }) }

  return (
    // The open plane: the canvas, the top bar and the sidebar share the page
    // ground, and hairlines set them apart. Screens set their white cards on
    // the ground. On every width the top bar is 44px tall. On a phone or tablet the
    // top menu and the sidebar fold into a drawer, and the brand gives way to
    // the workspace name.
    <div className="min-h-dvh bg-chrome">
      <a
        href={`#${mainContentId}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-ink focus:outline-2 focus:outline-ring"
      >
        Skip to content
      </a>

      {/* Sticky and in the flow, so the content starts below it and never sits under it. */}
      <header className="sticky top-0 z-30 flex h-11 shrink-0 items-center gap-2 border-b border-menu-line bg-menu px-2 min-[68.75rem]:px-5">
        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Open navigation" className="min-[68.75rem]:hidden">
              <MenuIcon className="size-5" aria-hidden="true" />
            </Button>
          </SheetTrigger>
          <SheetContent
            title={brand.name}
            closeLabel="Close navigation"
            className="bg-sidebar text-sidebar-ink"
            titleClassName="px-5 pt-5 pb-2 text-sm"
            onCloseAutoFocus={(event) => {
              if (navigatedFromDrawer.current) {
                navigatedFromDrawer.current = false
                event.preventDefault()
              }
            }}
          >
            <DrawerRail {...railProps} onNavigate={navigateFromDrawer} {...(sidebar === undefined ? {} : { extra: sidebar })} />
          </SheetContent>
        </Sheet>
        {/* Lines the brand up with the sidebar below it, so the top menu starts over the content. */}
        <p className="hidden w-55 shrink-0 items-center gap-2 text-sm font-medium text-ink min-[68.75rem]:flex">
          <ProductMark />
          {brand.name}
        </p>
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate font-medium text-ink min-[68.75rem]:hidden">
          <ProductMark />
          {workspace.name}
        </span>
        <MainMenu
          workspaceSlug={workspace.slug}
          {...(section === undefined ? {} : { section })}
          className="hidden min-w-0 flex-1 min-[68.75rem]:block"
        />
        {search === null ? null : <SearchBox workspaceSlug={workspace.slug} searchSlug={search.slug} className="w-40 shrink-0 sm:w-64" />}
        <AccountMenu
          account={session.account}
          canViewAuditLog={session.canViewAuditLog}
          platformAdmin={session.platformAdmin}
          onSignOut={signOut}
        />
      </header>

      <aside className="fixed top-11 bottom-0 left-0 hidden w-60 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-ink min-[68.75rem]:flex">
        <SidebarRail {...railProps} {...(sidebar === undefined ? {} : { extra: sidebar })} />
      </aside>

      <main
        id={mainContentId}
        tabIndex={-1}
        className="bg-chrome px-4 pt-4 pb-8 outline-none sm:px-6 min-[68.75rem]:pt-5 min-[68.75rem]:pr-8 min-[68.75rem]:pl-68"
      >
        <div className="mx-auto w-full max-w-[1092px]">{children}</div>
      </main>
    </div>
  )
}
