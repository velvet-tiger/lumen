/** Where the platform admin screens live in the UI. */
export const ADMIN_PAGE_PATH = '/admin'

/** One workspace's admin screen. */
export function adminWorkspacePath(slug: string): string {
  return `${ADMIN_PAGE_PATH}/workspaces/${encodeURIComponent(slug)}`
}
