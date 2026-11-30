import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router'

/**
 * Moves focus to the first heading of the screen after a navigation, so a
 * screen reader announces the new page.
 *
 * It runs above every signed-in screen, so it keeps working when the person
 * moves between workspace sections, account pages and records. It leaves focus
 * alone on first load, and after a replace. A replace is how a redirect
 * arrives, and the person did not choose it.
 */
export function useFocusHeadingOnNavigation(): void {
  const { pathname } = useLocation()
  const navigationType = useNavigationType()
  // Starts at the first path, so the first render (and React's StrictMode
  // re-run of effects) sees no change.
  const previousPathname = useRef(pathname)

  useEffect(() => {
    if (previousPathname.current === pathname) {
      return
    }

    previousPathname.current = pathname

    if (navigationType === 'REPLACE') {
      return
    }

    document.querySelector<HTMLElement>('main h1')?.focus()
  }, [pathname, navigationType])
}
