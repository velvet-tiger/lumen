import { parseSession } from './session.ts'
import type { Session, SessionSource } from './session.ts'

/*
 * TODO(LIT-12, LIT-15): This whole file is a placeholder.
 *
 * Sign-in (LIT-12) and workspaces (LIT-15) do not exist yet. Until they do,
 * this source returns a made-up account and the three decided workspaces, so
 * the app shell has something to show.
 *
 * It enforces no isolation. Every visitor gets the same session and sees all
 * three workspaces. Replace it with a source that reads the session and the
 * caller's workspaces from `/v1` once those endpoints exist, then delete it.
 */

const placeholderSession: unknown = {
  account: {
    name: 'Placeholder user',
    email: 'placeholder@example.invalid',
  },
  workspaces: [
    { id: 'placeholder-company', slug: 'company', name: 'Company' },
    { id: 'placeholder-nextrad', slug: 'nextrad', name: 'Nextrad' },
    { id: 'placeholder-literad', slug: 'literad', name: 'Literad' },
  ],
}

/** Builds the placeholder source. See the TODO at the top of this file. */
export function createPlaceholderSessionSource(): SessionSource {
  return {
    isPlaceholder: true,

    getSession(signal: AbortSignal): Promise<Session> {
      if (signal.aborted) {
        return Promise.reject(signal.reason)
      }

      // Parsed the way a real response would be, so the schema is exercised.
      return Promise.resolve(parseSession(placeholderSession))
    },

    // TODO(LIT-12): There is nothing to sign out of. This resolves without
    // doing anything, and the next getSession call signs the visitor back in.
    signOut(): Promise<void> {
      return Promise.resolve()
    },
  }
}
