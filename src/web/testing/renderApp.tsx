import { render } from '@testing-library/react'
import type { RenderResult } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { UserEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { createMemoryRouter } from 'react-router'
import type { DataRouter } from 'react-router'
import { vi } from 'vitest'
import type { Mock } from 'vitest'

import { LumenApp } from '../LumenApp.tsx'
import { createRoutes } from '../routes.tsx'
import type { Session, SessionSource } from '../session/session.ts'

/** A session source for tests, with spies on both methods. */
export type FakeSessionSource = SessionSource & {
  readonly getSession: Mock<SessionSource['getSession']>
  readonly signOut: Mock<SessionSource['signOut']>
}

/** Makes a fake source that answers with `session`, or fails with `failure`. */
export function fakeSessionSource(outcome: { readonly session: Session } | { readonly failure: Error }): FakeSessionSource {
  return {
    isPlaceholder: false,
    getSession: vi.fn<SessionSource['getSession']>(() =>
      'session' in outcome ? Promise.resolve(outcome.session) : Promise.reject(outcome.failure),
    ),
    signOut: vi.fn<SessionSource['signOut']>(() => Promise.resolve()),
  }
}

export type RenderedApp = RenderResult & {
  readonly user: UserEvent
  readonly router: DataRouter
}

/**
 * Renders the real routes at `path`, with an in-memory history. Wrapped in
 * StrictMode like the browser entry point, so effects run twice on mount here
 * too. Assert what the screen shows, not how often a source was called.
 */
export function renderApp(source: SessionSource, path: string): RenderedApp {
  const router = createMemoryRouter(createRoutes(), { initialEntries: [path] })
  const user = userEvent.setup()
  const result = render(
    <StrictMode>
      <LumenApp sessionSource={source} router={router} />
    </StrictMode>,
  )

  return { ...result, user, router }
}
