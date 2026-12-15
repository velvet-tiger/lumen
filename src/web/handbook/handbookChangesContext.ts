import { createContext, useContext } from 'react'

/**
 * Tells the handbook tree in the sidebar that the handbook changed on the
 * main screen without a navigation: a page moved on the Arrange screen, or
 * a page was archived, restored or reverted on its own page. A navigation
 * reloads the sidebar tree by itself.
 */
export interface HandbookChanges {
  /** Goes up by one on every change. */
  readonly version: number
  readonly changed: () => void
}

export const HandbookChangesContext = createContext<HandbookChanges | null>(null)

/**
 * The handbook's change count, or null outside a handbook screen. The record
 * screens serve every type, so a screen for a Vendor has no handbook to tell.
 */
export function useHandbookChanges(): HandbookChanges | null {
  return useContext(HandbookChangesContext)
}
