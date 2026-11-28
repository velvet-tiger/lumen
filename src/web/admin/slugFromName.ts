/**
 * A suggested short name for a workspace, from its name: lower-case letters
 * and digits, with single hyphens between words. The server checks the rule
 * again. Pure.
 */
export function slugFromName(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 100)
    .replace(/-+$/u, '')
}
