import { MenuIcon, SearchIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Link, useLocation } from 'react-router'

import { Button } from '../components/ui/button.tsx'
import { Sheet, SheetContent, SheetTrigger } from '../components/ui/sheet.tsx'
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { LumenMark } from './LumenMark.tsx'
import { Rail } from './Rail.tsx'
import type { Section } from './sections.ts'
import { sectionPath } from './sections.ts'

export type AppShellProps = {
  readonly workspace: Workspace
  /** Absent on account pages, which have no section to mark in the rail. */
  readonly section?: Section
  readonly children: ReactNode
}

/**
 * 1100px. Above it the sidebar is fixed in the tinted frame and the drawer is
 * not needed. Below it the frame folds into one top bar. Keep it in step with
 * the `min-[68.75rem]:` classes below.
 */
const fixedRailQuery = '(min-width: 68.75rem)'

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
  const { session, signOut } = useSignedInSession()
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

  const railProps = { session, workspace, onSignOut: signOut, ...(section === undefined ? {} : { section }) }

  return (
    // The open plane: the sidebar and the canvas share one ground with no line
    // between them, and screens set their white cards straight on it. On a
    // phone or tablet the sidebar folds into a 48px top bar and a drawer.
    <div className="min-h-dvh bg-chrome">
      <a
        href={`#${mainContentId}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-ink focus:outline-2 focus:outline-ring"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col bg-sidebar text-sidebar-ink min-[68.75rem]:flex">
        <p className="flex h-14 items-center gap-2 px-5 text-sm font-medium">
          <LumenMark />
          Lumen
        </p>
        <Rail {...railProps} />
      </aside>

      <div className="flex min-h-dvh flex-col min-[68.75rem]:pl-60">
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 bg-chrome px-2 min-[68.75rem]:hidden">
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
              titleClassName="px-5 pt-5 pb-2 text-sm"
              onCloseAutoFocus={(event) => {
                if (navigatedFromDrawer.current) {
                  navigatedFromDrawer.current = false
                  event.preventDefault()
                }
              }}
            >
              <Rail {...railProps} onNavigate={navigateFromDrawer} />
            </SheetContent>
          </Sheet>
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate font-medium text-ink">
            <LumenMark />
            {workspace.name}
          </span>
          <Link
            to={sectionPath(workspace.slug, 'search')}
            aria-label={`Search ${workspace.name}`}
            className="flex size-11 items-center justify-center rounded-md text-ink-muted hover:bg-sidebar-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
          >
            <SearchIcon className="size-4" aria-hidden="true" />
          </Link>
        </header>

        <main
          ref={main}
          id={mainContentId}
          tabIndex={-1}
          className="flex-1 bg-chrome px-4 pt-4 pb-8 outline-none sm:px-6 min-[68.75rem]:px-8 min-[68.75rem]:pt-8"
        >
          <div className="mx-auto w-full max-w-[1092px]">{children}</div>
        </main>
      </div>
    </div>
  )
}
