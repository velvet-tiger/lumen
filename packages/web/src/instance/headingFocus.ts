import { createContext } from 'react'

/**
 * Carries focus from one screen heading to the next (ADR-0034). After a
 * navigation the shell focuses the heading on the page. For a screen that is
 * still loading, that is a stand-in, and focus would be lost when the screen's
 * own heading replaces it.
 */
export type HeadingFocus = {
  /** A heading is leaving the page. */
  readonly leave: (heading: HTMLElement) => void
  /** A heading has come onto the page. It gets the focus the last one held, unless focus has since gone elsewhere. */
  readonly arrive: (heading: HTMLElement) => void
}

export function createHeadingFocus(): HeadingFocus {
  let held = false

  return {
    leave: (heading) => {
      held = document.activeElement === heading
    },
    arrive: (heading) => {
      if (held && (document.activeElement === null || document.activeElement === document.body)) {
        heading.focus()
      }

      held = false
    },
  }
}

export const HeadingFocusContext = createContext<HeadingFocus | null>(null)
