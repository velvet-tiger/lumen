import { createContext, useContext } from 'react'

import type { Session, SessionSource } from './session.ts'

/** The injected session source. Set once, at the root of the app. */
export const SessionSourceContext = createContext<SessionSource | null>(null)

/** What a signed-in screen can use: the session, a way to read it again, and a way to end it. */
export type SignedInSession = {
  readonly session: Session
  readonly signOut: () => void
  /**
   * Reads the session again, keeping the screen as it is until the answer
   * arrives. For after a change to the person's own workspaces, such as
   * accepting an invitation. Rejects when the session cannot be read.
   */
  readonly refresh: () => Promise<void>
}

export const SignedInSessionContext = createContext<SignedInSession | null>(null)

/** The app's session source. Throws if the app root did not provide one. */
export function useSessionSource(): SessionSource {
  const source = useContext(SessionSourceContext)

  if (source === null) {
    throw new Error('useSessionSource called outside SessionSourceContext. Render the app through LumenApp.')
  }

  return source
}

/** The signed-in session. Throws outside a loaded session, which is a bug. */
export function useSignedInSession(): SignedInSession {
  const value = useContext(SignedInSessionContext)

  if (value === null) {
    throw new Error('useSignedInSession called outside a loaded session. Render the screen under SessionRoot.')
  }

  return value
}
