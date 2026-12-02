import { RouterProvider } from 'react-router'
import type { DataRouter } from 'react-router'

import type { SectionsSource } from './api/sectionsApi.ts'
import type { SessionSource } from './session/session.ts'
import { SessionSourceContext } from './session/sessionContext.ts'
import { SectionsSourceContext } from './shell/sectionsSourceContext.ts'

export type LumenAppProps = {
  readonly sessionSource: SessionSource
  /** Where the signed-in screens read the rail sections. */
  readonly sectionsSource: SectionsSource
  readonly router: DataRouter
}

/**
 * The app root. Both dependencies come from outside: the browser entry point
 * passes the real router and sources, and tests pass a memory router and
 * fake sources.
 */
export function LumenApp({ sessionSource, sectionsSource, router }: LumenAppProps) {
  return (
    <SessionSourceContext value={sessionSource}>
      <SectionsSourceContext value={sectionsSource}>
        <RouterProvider router={router} />
      </SectionsSourceContext>
    </SessionSourceContext>
  )
}
