import { useCallback, useEffect, useMemo, useState } from 'react'
import { Outlet } from 'react-router'

import { SessionFailedPage, SessionLoadingPage, SignedOutPage, SignOutFailedPage } from '../pages/SessionStatePages.tsx'
import type { Session } from './session.ts'
import { SignedInSessionContext, useSessionSource } from './sessionContext.ts'
import type { SignedInSession } from './sessionContext.ts'

type SessionState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'signedIn'; readonly session: Session }
  // Sign-out failed, so the person may still be signed in. The session is
  // kept so they can go back to it, and a retry signs out again rather than
  // reloading the session, which would sign them back in.
  | { readonly kind: 'signOutFailed'; readonly message: string; readonly session: Session }
  | { readonly kind: 'signedOut' }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Loads the session before any signed-in screen renders, and gives those
 * screens the session through context. While it loads, fails or after
 * sign-out it shows a page that says so, never a blank screen.
 */
export function SessionRoot() {
  const source = useSessionSource()
  const [state, setState] = useState<SessionState>({ kind: 'loading' })
  // Bumped to load the session again, after a failure or a sign-out.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    source.getSession(controller.signal).then(
      (session) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'signedIn', session })
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'failed', message: messageOf(error) })
        }
      },
    )

    return () => controller.abort()
  }, [source, attempt])

  const reload = useCallback(() => {
    setState({ kind: 'loading' })
    setAttempt((previous) => previous + 1)
  }, [])

  const signOutOf = useCallback(
    (session: Session) => {
      source.signOut().then(
        () => setState({ kind: 'signedOut' }),
        (error: unknown) => setState({ kind: 'signOutFailed', message: messageOf(error), session }),
      )
    },
    [source],
  )

  const signedIn = useMemo<SignedInSession | null>(
    () =>
      state.kind === 'signedIn'
        ? { session: state.session, isPlaceholder: source.isPlaceholder, signOut: () => signOutOf(state.session) }
        : null,
    [state, source, signOutOf],
  )

  switch (state.kind) {
    case 'loading':
      return <SessionLoadingPage />
    case 'failed':
      return <SessionFailedPage message={state.message} onRetry={reload} />
    case 'signOutFailed':
      return (
        <SignOutFailedPage
          message={state.message}
          onRetry={() => signOutOf(state.session)}
          onCancel={() => setState({ kind: 'signedIn', session: state.session })}
        />
      )
    case 'signedOut':
      return <SignedOutPage onSignIn={reload} />
    case 'signedIn':
      return (
        <SignedInSessionContext value={signedIn}>
          <Outlet />
        </SignedInSessionContext>
      )
  }
}
