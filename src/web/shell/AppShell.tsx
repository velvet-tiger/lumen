import { MenuIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { brand } from '../../instance/brand.ts'
import { Button } from '../components/ui/button.tsx'
import { Sheet, SheetContent, SheetTrigger } from '../components/ui/sheet.tsx'
import { SearchBox } from '../search/SearchBox.tsx'
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { ProductMark } from './ProductMark.tsx'
import { Rail } from './Rail.tsx'
import type { Section } from './sections.ts'
import { useRail } from './sections.ts'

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

/** Whether `target` is a combobox showing its list, such as the search box with suggestions open. */
function isOpenCombobox(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.getAttribute('role') === 'combobox' && target.getAttribute('aria-expanded') === 'true'
}

/**
 * The frame every signed-in screen sits in. From the `md` breakpoint up the
 * rail is fixed on the left. Below it, a top bar opens the same rail in a
 * drawer, so the content gets the full width of a phone.
 */
export function AppShell({ workspace, section, children }: AppShellProps) {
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
          <ProductMark />
          {brand.name}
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
              title={brand.name}
              closeLabel="Close navigation"
              className="bg-sidebar text-sidebar-ink"
              titleClassName="px-5 pt-5 pb-2 text-sm"
              onEscapeKeyDown={(event) => {
                // Radix hears Escape on the document before the search box does. With the
                // box's suggestions open, Escape closes those, and the drawer stays.
                if (isOpenCombobox(event.target)) {
                  event.preventDefault()
                }
              }}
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
            <ProductMark />
            {workspace.name}
          </span>
          {search === null ? null : <SearchBox workspaceSlug={workspace.slug} searchSlug={search.slug} className="w-40 shrink-0 sm:w-64" />}
        </header>

        <main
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
