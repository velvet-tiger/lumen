/**
 * Where a Kelpie connection may point (VEL-556, ADR-0024). Lumen sends the
 * workspace key to this address, so it is checked before anything is sent.
 *
 * Two kinds of address pass:
 *
 * - Kelpie Cloud's own host, over https only.
 * - A loopback address, for a developer running Kelpie on their own machine,
 *   over http or https.
 *
 * Only the origin is kept. A path, query, fragment or credentials is refused,
 * so the key is never sent to a place the owner did not mean.
 */

/** Kelpie Cloud's Australian host (plan §8). The Kelpie docs name a host that does not resolve; VEL-555 found this. */
export const KELPIE_CLOUD_HOST = 'au.kelpiecrm.com'

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1'])

/** The origin to store for `input`, or null when Lumen does not send a key to that address. */
export function kelpieOriginOf(input: string): string | null {
  const url = parseUrl(input.trim())

  if (url === null) {
    return null
  }

  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    return null
  }

  if (LOOPBACK_HOSTS.has(url.hostname)) {
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  }

  return url.hostname === KELPIE_CLOUD_HOST && url.protocol === 'https:' ? url.origin : null
}

/** A URL, or null for text that is not one. Anything else from `new URL` is a bug and is thrown. */
function parseUrl(text: string): URL | null {
  try {
    return new URL(text)
  } catch (error: unknown) {
    // `new URL` throws a TypeError for text that is not a URL. That is the expected bad input here.
    if (error instanceof TypeError) {
      return null
    }

    throw error
  }
}
