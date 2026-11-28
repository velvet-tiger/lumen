import { MenuIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useLocation } from 'react-router'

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

/** Tailwind's `md` breakpoint. Above it the rail is fixed and the drawer is not needed. */
const fixedRailQuery = '(min-width: 48rem)'

const mainContentId = 'main-content'

/**
 * Closes the drawer when the window widens past `md`, where the fixed rail
 * takes over. Otherwise the drawer would stay open over the fixed rail.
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
 * Moves focus to the page heading after navigating inside the shell, so a
 * screen reader announces the new page. It leaves focus alone on first load.
 */
function useFocusHeadingOnNavigation(main: RefObject<HTMLElement | null>): void {
  const { pathname } = useLocation()
  // Starts at the first path, so the first render (and React's StrictMode
  // re-run of effects) sees no change.
  const previousPathname = useRef(pathname)

  useEffect(() => {
    if (previousPathname.current === pathname) {
      return
    }

    previousPathname.current = pathname
    main.current?.querySelector<HTMLElement>('h1')?.focus()
  }, [pathname, main])
}

/**
 * The frame every signed-in screen sits in. From the `md` breakpoint up the
 * rail is fixed on the left. Below it, a top bar opens the same rail in a
 * drawer, so the content gets the full width of a phone.
 */
export function AppShell({ workspace, section, children }: AppShellProps) {
  const { session, isPlaceholder, signOut } = useSignedInSession()
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Set when the drawer closes because the person navigated. Radix would
  // otherwise return focus to the menu button, over the new page's heading.
  const navigatedFromDrawer = useRef(false)
  const main = useRef<HTMLElement>(null)

  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const navigateFromDrawer = useCallback(() => {
    navigatedFromDrawer.current = true
    setDrawerOpen(false)
  }, [])

  useCloseWhenRailFixed(closeDrawer)
  useFocusHeadingOnNavigation(main)

  const railProps = { session, workspace, section, onSignOut: signOut }

  return (
    <div className="min-h-dvh">
      <a
        href={`#${mainContentId}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-ink focus:shadow-lg focus:outline-2 focus:outline-ring"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col bg-sidebar text-sidebar-ink md:flex">
        <p className="px-5 pt-5 pb-2 text-lg font-semibold tracking-tight">Lumen</p>
        <Rail {...railProps} showPlaceholderBadge={isPlaceholder} />
      </aside>

      <div className="flex min-h-dvh flex-col md:pl-64">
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
              onCloseAutoFocus={(event) => {
                if (navigatedFromDrawer.current) {
                  navigatedFromDrawer.current = false
                  event.preventDefault()
                }
              }}
            >
              {/* The top bar already shows the placeholder badge on phones. */}
              <Rail {...railProps} showPlaceholderBadge={false} onNavigate={navigateFromDrawer} />
            </SheetContent>
          </Sheet>
          <span className="min-w-0 flex-1 truncate font-semibold text-ink">{workspace.name}</span>
          {isPlaceholder ? <PlaceholderSessionBadge /> : null}
        </header>

        <main ref={main} id={mainContentId} tabIndex={-1} className="flex-1 p-4 outline-none sm:p-6 md:p-10">
          {children}
        </main>
      </div>
    </div>
  )
}
