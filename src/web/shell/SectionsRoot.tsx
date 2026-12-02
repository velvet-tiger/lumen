import { useCallback, useEffect, useState } from 'react'
import { Outlet } from 'react-router'

import { messageOf } from '../api/request.ts'
import { SectionsFailedPage, SessionLoadingPage } from '../pages/SessionStatePages.tsx'
import { RailContext, railFrom } from './sections.ts'
import type { Rail } from './sections.ts'
import { useSectionsSource } from './sectionsSourceContext.ts'

type RailState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'loaded'; readonly rail: Rail }

/**
 * Loads the rail once after sign-in, and gives it to every signed-in screen
 * under it through context. While it loads or when it fails, it shows a page
 * that says so, never a screen with no sections.
 */
export function SectionsRoot() {
  const source = useSectionsSource()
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

  switch (state.kind) {
    case 'loading':
      return <SessionLoadingPage />
    case 'failed':
      return <SectionsFailedPage message={state.message} onRetry={reload} />
    case 'loaded':
      return (
        <RailContext value={state.rail}>
          <Outlet />
        </RailContext>
      )
  }
}
