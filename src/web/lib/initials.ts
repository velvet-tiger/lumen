/**
 * Up to two initials from a display name: the first letter of the first and
 * last words. Returns "?" for a blank name, so an avatar is never empty.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0)
  const first = words[0]?.[0]
  const last = words.length > 1 ? words[words.length - 1]?.[0] : undefined

  if (first === undefined) {
    return '?'
  }

  return `${first}${last ?? ''}`.toUpperCase()
}
