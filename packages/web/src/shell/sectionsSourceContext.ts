import { createContext, useContext } from 'react'

import type { SectionsSource } from '../api/sectionsApi.ts'

/** The injected sections source. Set once, at the root of the app, like the session source. */
export const SectionsSourceContext = createContext<SectionsSource | null>(null)

/** The app's sections source. Throws if the app root did not provide one. */
export function useSectionsSource(): SectionsSource {
  const source = useContext(SectionsSourceContext)

  if (source === null) {
    throw new Error('useSectionsSource called outside SectionsSourceContext. Render the app through LumenApp.')
  }

  return source
}
