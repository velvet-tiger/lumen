import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useSearchParams } from 'react-router'

import { CONNECT_PAGE_PATH, oauthQueryFrom } from '../connect/connectPaths.ts'

import { SessionFailedPage, SessionLoadingPage, SignInPage, SignOutFailedPage } from '../pages/SessionStatePages.tsx'
import { useFocusHeadingOnNavigation } from '../shell/useFocusHeadingOnNavigation.ts'
import type { Session, SessionLookup } from './session.ts'
import { SignedInSessionContext, useSessionSource } from './sessionContext.ts'
import type { SignedInSession } from './sessionContext.ts'
import { signInErrorMessage } from './signInErrors.ts'

type SessionState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'signedIn'; readonly session: Session }
  // Sign-out failed, so the person may still be signed in. The session is
  // kept so they can go back to it, and a retry signs out again rather than
  // reloading the session, which would sign them back in.
  | {
      readonly kind: 'signOutFailed'
      readonly message: string
      readonly session: Session
      readonly retrying: boolean
    }
  // Nobody is signed in. `afterSignOut` is true when the person has just
  // signed out here, rather than arriving without a session.
  | {
      readonly kind: 'signedOut'
      readonly afterSignOut: boolean
      readonly signingIn: boolean
      readonly failure: string | null
    }

/** The state a session lookup leads to, on load and on refresh. */
function stateFor(lookup: SessionLookup): SessionState {
  return lookup.kind === 'signedIn'
    ? { kind: 'signedIn', session: lookup.session }
    : { kind: 'signedOut', afterSignOut: false, signingIn: false, failure: null }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Loads the session before any signed-in screen renders, and gives those
 * screens the session through context. While it loads, fails, or when nobody
 * is signed in, it shows a page that says so, never a blank screen.
 */
export function SessionRoot() {
  const source = useSessionSource()
  // Above every signed-in route, so focus follows navigation between all of them.
  useFocusHeadingOnNavigation()
  // Better Auth sends a refused sign-in back here with `?error=<code>`.
  const [searchParams] = useSearchParams()
  const location = useLocation()
  // On the consent page, sign-in carries the client's signed request through Google and back (VEL-550).
  const oauthQuery = location.pathname === CONNECT_PAGE_PATH ? (oauthQueryFrom(location.search) ?? undefined) : undefined
  const refusal = signInErrorMessage(searchParams.get('error'))
  const [state, setState] = useState<SessionState>({ kind: 'loading' })
  // Bumped to load the session again after a failure.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    source.getSession(controller.signal).then(
      (lookup) => {
        if (controller.signal.aborted) {
          return
        }

        setState(stateFor(lookup))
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

  // True while a signIn call is unanswered, for the same reason as below.
  const signInInFlight = useRef(false)

  const signIn = useCallback(
    (afterSignOut: boolean) => {
      if (signInInFlight.current) {
        return
      }

      signInInFlight.current = true
      setState({ kind: 'signedOut', afterSignOut, signingIn: true, failure: null })
      // On success the browser leaves for Google and this page goes with it,
      // so only a failure needs handling.
      source.signIn(oauthQuery).catch((error: unknown) => {
        signInInFlight.current = false
        setState({ kind: 'signedOut', afterSignOut, signingIn: false, failure: messageOf(error) })
      })
    },
    [source, oauthQuery],
  )

  // If the person comes back from Google with the Back button, the browser
  // may restore this page as it was, with sign-in still "opening". Let them
  // try again.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent): void => {
      if (!event.persisted) {
        return
      }

      signInInFlight.current = false
      setState((previous) => (previous.kind === 'signedOut' ? { ...previous, signingIn: false } : previous))
    }

    window.addEventListener('pageshow', onPageShow)

    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])

  // True while a signOut call is unanswered. A ref, not state, so a second
  // click in the same frame sees it before React re-renders.
  const signOutInFlight = useRef(false)
  // Bumped by each refresh and when sign-out starts. A refresh applies its
  // answer only if nothing newer began meanwhile, so a late "signed in" never
  // undoes a sign-out.
  const refreshGeneration = useRef(0)

  const signOutOf = useCallback(
    (session: Session) => {
      if (signOutInFlight.current) {
        return
      }

      signOutInFlight.current = true
      refreshGeneration.current += 1
      source.signOut().then(
        () => {
          signOutInFlight.current = false
          setState({ kind: 'signedOut', afterSignOut: true, signingIn: false, failure: null })
        },
        (error: unknown) => {
          signOutInFlight.current = false
          setState({ kind: 'signOutFailed', message: messageOf(error), session, retrying: false })
        },
      )
    },
    [source],
  )

  const retrySignOut = useCallback(
    (session: Session, message: string) => {
      setState({ kind: 'signOutFailed', message, session, retrying: true })
      signOutOf(session)
    },
    [signOutOf],
  )

  const refresh = useCallback(async () => {
    refreshGeneration.current += 1
    const generation = refreshGeneration.current
    const lookup = await source.getSession(new AbortController().signal)

    // A sign-out or a newer refresh began while this one was in flight. Its answer is stale.
    if (generation !== refreshGeneration.current) {
      return
    }

    setState(stateFor(lookup))
  }, [source])

  const signedIn = useMemo<SignedInSession | null>(
    () =>
      state.kind === 'signedIn'
        ? { session: state.session, signOut: () => signOutOf(state.session), refresh }
        : null,
    [state, signOutOf, refresh],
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
          retrying={state.retrying}
          onRetry={() => retrySignOut(state.session, state.message)}
          onCancel={() => setState({ kind: 'signedIn', session: state.session })}
        />
      )
    case 'signedOut':
      return (
        <SignInPage
          signedOut={state.afterSignOut}
          // A refusal belongs to the sign-in that just came back. It is stale
          // once the person has signed out here, or has started a new sign-in.
          refusal={state.afterSignOut || state.signingIn ? null : refusal}
          signingIn={state.signingIn}
          failure={state.failure}
          onSignIn={() => signIn(state.afterSignOut)}
        />
      )
    case 'signedIn':
      return (
        <SignedInSessionContext value={signedIn}>
          <Outlet />
        </SignedInSessionContext>
      )
  }
}
