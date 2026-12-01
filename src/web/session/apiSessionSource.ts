import { z } from 'zod'

import { CONNECT_PAGE_PATH } from '../connect/connectPaths.ts'
import { parseSession } from './session.ts'
import type { SessionLookup, SessionSource } from './session.ts'

/**
 * The session source backed by the API. It reads `/v1/session`, and signs in
 * and out through Better Auth's endpoints under `/v1/auth`.
 *
 * Plain `fetch` rather than Better Auth's browser client: the UI needs three
 * calls, and this keeps the auth library out of the browser bundle.
 */

export const SESSION_URL = '/v1/session'
export const SIGN_IN_URL = '/v1/auth/sign-in/social'
export const SIGN_OUT_URL = '/v1/auth/sign-out'

/** Thrown when the API answers in a way the UI cannot use. */
export class SessionRequestError extends Error {
  override readonly name = 'SessionRequestError'
}

export interface ApiSessionSourceDependencies {
  readonly fetch: typeof fetch
  /** Sends the browser to Google. `window.location.assign` in the app. */
  readonly redirectTo: (url: string) => void
}

const signInResponseSchema = z.object({ url: z.url({ protocol: /^https$/u }) })

function describeFailure(action: string, response: Response): SessionRequestError {
  return new SessionRequestError(`${action} failed: the server answered ${response.status} ${response.statusText}.`.trim())
}

function postJson(dependencies: ApiSessionSourceDependencies, url: string, body: object): Promise<Response> {
  return dependencies.fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
}

export function createApiSessionSource(dependencies: ApiSessionSourceDependencies): SessionSource {
  return {
    async getSession(signal: AbortSignal): Promise<SessionLookup> {
      const response = await dependencies.fetch(SESSION_URL, {
        signal,
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })

      if (response.status === 401) {
        return { kind: 'signedOut' }
      }

      if (!response.ok) {
        throw describeFailure('Loading your session', response)
      }

      return { kind: 'signedIn', session: parseSession(await response.json()) }
    },

    async signIn(oauthQuery?: string): Promise<void> {
      // Both URLs are paths on this origin. Better Auth refuses any other
      // origin. A refusal comes back to `/` with `?error=<code>`. With an
      // `oauth_query`, the OAuth plugin checks its signature and, after
      // Google, sends the browser back to the consent page instead, and a
      // refusal comes back to the consent page too, with the signed query.
      const errorCallbackURL = oauthQuery === undefined ? '/' : `${CONNECT_PAGE_PATH}?${oauthQuery}`
      const response = await postJson(dependencies, SIGN_IN_URL, {
        provider: 'google',
        callbackURL: '/',
        errorCallbackURL,
        ...(oauthQuery === undefined ? {} : { oauth_query: oauthQuery }),
      })

      if (!response.ok) {
        throw describeFailure('Starting sign-in', response)
      }

      const parsed = signInResponseSchema.safeParse(await response.json())

      if (!parsed.success) {
        throw new SessionRequestError('Starting sign-in failed: the server did not say where to sign in.')
      }

      dependencies.redirectTo(parsed.data.url)
    },

    async signOut(): Promise<void> {
      const response = await postJson(dependencies, SIGN_OUT_URL, {})

      if (!response.ok) {
        throw describeFailure('Signing out', response)
      }
    },
  }
}
