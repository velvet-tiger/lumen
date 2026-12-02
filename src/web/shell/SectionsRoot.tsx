import { useCallback, useEffect, useState } from 'react'
import { Outlet } from 'react-router'

import { messageOf } from '../api/request.ts'
import { SectionsRefusedError } from '../api/sectionsApi.ts'
import { SectionsFailedPage, SessionLoadingPage } from '../pages/SessionStatePages.tsx'
import { useSignedInSession } from '../session/sessionContext.ts'
import { RailContext, railFrom } from './sections.ts'
import type { Rail } from './sections.ts'
import { useSectionsSource } from './sectionsSourceContext.ts'

type RailState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'loaded'; readonly rail: Rail }

/** True when the server says the session behind the request has ended. */
function sessionEnded(error: unknown): boolean {
  return error instanceof SectionsRefusedError && error.code === 'unauthenticated'
}

/**
 * Loads the rail once after sign-in, and gives it to every signed-in screen
 * under it through context. While it loads or when it fails, it shows a page
 * that says so, never a screen with no sections.
 *
 * When the server says the session has ended, it reads the session again, so
 * `SessionRoot` shows sign-in. If the session is still live, the failure page
 * stays, with "Try again".
 */
export function SectionsRoot() {
  const source = useSectionsSource()
  const { refresh, signOut } = useSignedInSession()
  const [state, setState] = useState<RailState>({ kind: 'loading' })
  // Bumped to load the rail again after a failure.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    source
      .getSections(controller.signal)
      .then((served) => railFrom(served))
      .then(
        (rail) => {
          if (!controller.signal.aborted) {
            setState({ kind: 'loaded', rail })
          }
        },
        (error: unknown) => {
          if (controller.signal.aborted) {
            return
          }

          setState({ kind: 'failed', message: messageOf(error) })

          if (sessionEnded(error)) {
            // A failed re-read leaves the failure page as it is, with its own message.
            refresh().catch((refreshError: unknown) => {
              if (!controller.signal.aborted) {
                setState({ kind: 'failed', message: messageOf(refreshError) })
              }
            })
          }
        },
      )

    return () => controller.abort()
  }, [source, attempt, refresh])

  const reload = useCallback(() => {
    setState({ kind: 'loading' })
    setAttempt((previous) => previous + 1)
  }, [])

  switch (state.kind) {
    case 'loading':
      return <SessionLoadingPage />
    case 'failed':
      return <SectionsFailedPage message={state.message} onRetry={reload} onSignOut={signOut} />
    case 'loaded':
      return (
        <RailContext value={state.rail}>
          <Outlet />
        </RailContext>
      )
  }
}
