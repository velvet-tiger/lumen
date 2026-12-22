/**
 * True when the browser would send `address` to this origin exactly as its
 * path is written. The browser rewrites `..` and `.`, plain or percent-encoded,
 * a backslash and a tab, so an id of `..` would name another route. It also
 * encodes a space, so a value put in without `encodeURIComponent` is false too.
 */
export function isPathAsWritten(address: string): boolean {
  const { origin } = window.location

  // Without this, `//other.example/v1/` and `v1/` would be read against the page's address.
  if (!address.startsWith('/') || !URL.canParse(address, origin)) {
    return false
  }

  const url = new URL(address, origin)

  return url.origin === origin && url.pathname === address.split(/[?#]/u, 1)[0]
}

/**
 * `to`, when it is an address in this app from its start. `Link` and
 * `useNavigate` both take only that: a relative address would depend on how
 * core nests its routes, and an outside one needs a plain `<a>`.
 */
export function appAddress(to: string): string {
  if (!isPathAsWritten(to)) {
    throw new Error(`"${to}" is not an address in this app. Start it with /, as basePath does, and encode each value in it. For another site, use <a>.`)
  }

  return to
}
