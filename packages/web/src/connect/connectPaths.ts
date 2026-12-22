/**
 * Where the OAuth pages live (VEL-550). `/connect` is the page the server's
 * OAuth plugin sends the browser to (`OAUTH_CONSENT_PAGE` in
 * `packages/server/src/auth/oauthProviderPlugin.ts`); the two must match.
 */
export const CONNECT_PAGE_PATH = '/connect'

export const CONNECTED_APPS_PAGE_PATH = '/account/connected-apps'

/** What sign-in adds to the page's address when it is refused. Not part of the signed query. */
const SIGN_IN_ERROR_PARAMETERS = new Set(['error', 'error_description'])

/** A query part's name, decoded, or null when its percent-encoding is malformed. Pure. */
function parameterName(part: string): string | null {
  try {
    return decodeURIComponent(part.split('=')[0] ?? '')
  } catch (error: unknown) {
    // Only a malformed percent-encoding is expected here, such as a hand-edited address.
    if (error instanceof URIError) {
      return null
    }

    throw error
  }
}

/**
 * The signed query the OAuth plugin sent the browser to `/connect` with,
 * from the page's search string, without the `error` a refused sign-in adds.
 * Parameters are kept exactly as sent, so the signature still matches. Null
 * when there is none, or when the address is malformed: the page then says
 * the request expired or was changed. Pure.
 */
export function oauthQueryFrom(search: string): string | null {
  const parts = search
    .replace(/^\?/u, '')
    .split('&')
    .filter((part) => part.length > 0)
  const names = parts.map(parameterName)

  if (names.includes(null)) {
    return null
  }

  const kept = parts.filter((_, index) => !SIGN_IN_ERROR_PARAMETERS.has(names[index] ?? ''))

  return kept.length === 0 ? null : kept.join('&')
}
