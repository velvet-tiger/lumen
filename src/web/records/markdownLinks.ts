/**
 * True for an address inside Lumen: a path from the root (`/w/...`), a
 * fragment (`#...`) or a query (`?...`). `//host` and `/\host` are other
 * sites to a browser, so they count as external, as does everything else.
 * Pure.
 */
export function isInternalHref(href: string): boolean {
  if (href.startsWith('#') || href.startsWith('?')) {
    return true
  }

  return href.startsWith('/') && href[1] !== '/' && href[1] !== '\\'
}
