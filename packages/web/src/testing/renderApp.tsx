import { render } from '@testing-library/react'
import type { RenderResult } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { UserEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { createMemoryRouter } from 'react-router'
import type { DataRouter } from 'react-router'
import { vi } from 'vitest'
import type { Mock } from 'vitest'

import type { SectionsSource } from '../api/sectionsApi.ts'
import type { Brand } from '../brand/brand.ts'
import type { InstanceComponents } from '../instance/componentTypes.ts'
import { LumenApp } from '../LumenApp.tsx'
import { createRoutes } from '../routes.tsx'
import type { Session, SessionLookup, SessionSource } from '../session/session.ts'
import { testBrand } from './brand.ts'
import { fakeSectionsSource, testRail } from './sections.ts'

/** A session source for tests, with spies on every method. */
export type FakeSessionSource = SessionSource & {
  readonly getSession: Mock<SessionSource['getSession']>
  readonly signIn: Mock<SessionSource['signIn']>
  readonly signOut: Mock<SessionSource['signOut']>
}

export type FakeSessionOutcome =
  | { readonly session: Session }
  | { readonly signedOut: true }
  | { readonly failure: Error }

function lookupFor(outcome: FakeSessionOutcome): Promise<SessionLookup> {
  if ('session' in outcome) {
    return Promise.resolve({ kind: 'signedIn', session: outcome.session })
  }

  return 'signedOut' in outcome ? Promise.resolve({ kind: 'signedOut' }) : Promise.reject(outcome.failure)
}

/**
 * Makes a fake source that answers with `session`, says nobody is signed in,
 * or fails with `failure`. Its signIn never settles, like the real one, which
 * leaves the page for Google.
 */
export function fakeSessionSource(outcome: FakeSessionOutcome): FakeSessionSource {
  return {
    getSession: vi.fn<SessionSource['getSession']>(() => lookupFor(outcome)),
    signIn: vi.fn<SessionSource['signIn']>(() => new Promise<void>(() => undefined)),
    signOut: vi.fn<SessionSource['signOut']>(() => Promise.resolve()),
  }
}

export type RenderedApp = RenderResult & {
  readonly user: UserEvent
  readonly router: DataRouter
}

/**
 * Renders the real routes at `path`, with an in-memory history. `state` is the
 * location state the page is reached with, as a link would send it. Wrapped in
 * StrictMode like the browser entry point, so effects run twice on mount here
 * too. Assert what the screen shows, not how often a source was called.
 * `sections` serves the rail; by default `testRail`. `brand` is the
 * instance's brand; by default the neutral `testBrand`. `components` is its
 * own screens and panels; by default none.
 */
export function renderApp(
  source: SessionSource,
  path: string,
  state?: unknown,
  sections: SectionsSource = fakeSectionsSource({ rail: testRail }),
  brand: Brand = testBrand,
  components?: InstanceComponents,
): RenderedApp {
  const router = createMemoryRouter(createRoutes(), { initialEntries: [state === undefined ? path : { pathname: path, state }] })
  const user = userEvent.setup()
  const result = render(
    <StrictMode>
      <LumenApp brand={brand} sessionSource={source} sectionsSource={sections} router={router} {...(components === undefined ? {} : { components })} />
    </StrictMode>,
  )

  return { ...result, user, router }
}
