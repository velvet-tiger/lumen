/**
 * Where the OAuth pages live (LIT-44). `/connect` is the page the server's
 * OAuth plugin sends the browser to (`OAUTH_CONSENT_PAGE` in
 * `src/server/auth/oauthProviderPlugin.ts`); the two must match.
 */
export const CONNECT_PAGE_PATH = '/connect'

export const CONNECTED_APPS_PAGE_PATH = '/account/connected-apps'

/** What sign-in adds to the page's address when it is refused. Not part of the signed query. */
const SIGN_IN_ERROR_PARAMETERS = new Set(['error', 'error_description'])

/**
 * The signed query the OAuth plugin sent the browser to `/connect` with,
 * from the page's search string, without the `error` a refused sign-in adds.
 * Parameters are kept exactly as sent, so the signature still matches. Null
 * when there is none. Pure.
 */
export function oauthQueryFrom(search: string): string | null {
  const kept = search
    .replace(/^\?/u, '')
    .split('&')
    .filter((part) => part.length > 0 && !SIGN_IN_ERROR_PARAMETERS.has(decodeURIComponent(part.split('=')[0] ?? '')))

  return kept.length === 0 ? null : kept.join('&')
}
