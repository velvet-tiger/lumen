import { RouterProvider } from 'react-router'
import type { DataRouter } from 'react-router'

import type { SessionSource } from './session/session.ts'
import { SessionSourceContext } from './session/sessionContext.ts'

export type LumenAppProps = {
  readonly sessionSource: SessionSource
  readonly router: DataRouter
}

/**
 * The app root. Both dependencies come from outside: the browser entry point
 * passes the real router and session source, and tests pass a memory router
 * and a fake source.
 */
export function LumenApp({ sessionSource, router }: LumenAppProps) {
  return (
    <SessionSourceContext value={sessionSource}>
      <RouterProvider router={router} />
    </SessionSourceContext>
  )
}
