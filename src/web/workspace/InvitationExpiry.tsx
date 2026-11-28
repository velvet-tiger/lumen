import { Badge } from '../components/ui/badge.tsx'
import { formatDate } from './labels.ts'

/**
 * When an invitation expires, or an "Expired" badge once it has. `now` is
 * passed in, so the caller decides when the time is read: React components
 * must not read the clock while rendering.
 */
export function InvitationExpiry({ expiresAt, now }: { readonly expiresAt: string; readonly now: number }) {
  return new Date(expiresAt).getTime() <= now ? <Badge tone="warning">Expired</Badge> : <time dateTime={expiresAt}>{formatDate(expiresAt)}</time>
}
