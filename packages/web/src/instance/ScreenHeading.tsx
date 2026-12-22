import { useContext, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'

import { HeadingFocusContext } from './headingFocus.ts'

/**
 * A screen's title, as an `h1` the shell can move focus to after a
 * navigation. A screen shows one in every state, its loading state included,
 * or a screen reader announces nothing.
 */
export function ScreenHeading({ children }: { readonly children: ReactNode }) {
  const focus = useContext(HeadingFocusContext)
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    const element = heading.current

    if (focus === null || element === null) {
      return
    }

    focus.arrive(element)

    return () => focus.leave(element)
  }, [focus])

  return (
    // Focusable from script only: the shell moves focus here after navigation.
    <h1 ref={heading} tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
      {children}
    </h1>
  )
}
