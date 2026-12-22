import { useCallback, useEffect, useState } from 'react'
import { Outlet } from 'react-router'

import { messageOf } from '../api/request.ts'
import { SectionsRefusedError } from '../api/sectionsApi.ts'
import { MissingComponentsError, requireComponents, useInstanceComponents } from '../instance/instanceComponents.ts'
import { reportFailure } from '../instance/reportFailure.ts'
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
 * When the server says the session has ended, it keeps the loading page and
 * reads the session again, so `SessionRoot` shows sign-in. Only if the session
 * is still live, or cannot be read, does it show the failure page.
 * It never reloads the rail by itself, so a 401 cannot start a loop.
 *
 * It also checks that the app has a component for every screen and panel the
 * server names (ADR-0034), and shows the failure page when it does not.
 */
export function SectionsRoot() {
  const source = useSectionsSource()
  const components = useInstanceComponents()
  const { refresh, signOut } = useSignedInSession()
  const [state, setState] = useState<RailState>({ kind: 'loading' })
  // Bumped to load the rail again after a failure.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    source
      .getSections(controller.signal)
      .then((served) => {
        const rail = railFrom(served)
        requireComponents(rail, components)

        return rail
      })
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

          if (error instanceof MissingComponentsError) {
            // For whoever built the app. The page shows the same words.
            reportFailure(error.message)
          }

          if (!sessionEnded(error)) {
            setState({ kind: 'failed', message: messageOf(error) })
            return
          }

          // An ended session unmounts this screen when the refresh settles. Still here means the session is live.
          refresh().then(
            () => {
              if (!controller.signal.aborted) {
                setState({ kind: 'failed', message: messageOf(error) })
              }
            },
            (refreshError: unknown) => {
              if (!controller.signal.aborted) {
                setState({ kind: 'failed', message: messageOf(refreshError) })
              }
            },
          )
        },
      )

    return () => controller.abort()
  }, [source, components, attempt, refresh])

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
